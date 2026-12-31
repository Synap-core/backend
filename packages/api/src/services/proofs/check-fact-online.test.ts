/**
 * From the source's answer to the verdict: a real P-256 key file, the real
 * signer, the real door. Only the network is a stub (`safePublicFetch`).
 */
import crypto from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { fetchStub } = vi.hoisted(() => ({ fetchStub: vi.fn() }));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/shared-utils")>()),
  safePublicFetch: fetchStub,
}));

import {
  _resetPodIdentityForTest,
  POD_RECEIPT_TYP,
  signPodJwt,
} from "../../utils/pod-identity.js";
import { checkFactOnline } from "./check-fact-online.js";
import { isFrenchCompanyId } from "./sources/french-company-id.js";
import { verifyProof } from "./verify-proof.js";

const ORIGIN = "https://pod.lab1.synap.test";
const SIREN = "732829320";
const SIRET = "73282932000074";
const AT = new Date("2026-06-15T10:00:00.000Z");
const dir = mkdtempSync(path.join(tmpdir(), "pod-receipt-"));
const saved = {
  file: process.env.SYNAP_POD_IDENTITY_KEY_FILE,
  url: process.env.PUBLIC_URL,
};

function newKey(): crypto.KeyObject {
  return crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey;
}

function usePodKey(key: crypto.KeyObject) {
  const file = path.join(dir, `${crypto.randomUUID()}.pem`);
  const pem = key.export({ format: "pem", type: "pkcs8" }) as string;
  writeFileSync(file, pem, { mode: 0o600 });
  process.env.SYNAP_POD_IDENTITY_KEY_FILE = file;
  _resetPodIdentityForTest();
}

let podKey: crypto.KeyObject;
beforeEach(() => {
  vi.useFakeTimers({ now: AT, toFake: ["Date", "setTimeout", "clearTimeout"] });
  fetchStub.mockReset();
  process.env.PUBLIC_URL = ORIGIN;
  podKey = newKey();
  usePodKey(podKey);
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => {
  if (saved.file === undefined) delete process.env.SYNAP_POD_IDENTITY_KEY_FILE;
  else process.env.SYNAP_POD_IDENTITY_KEY_FILE = saved.file;
  if (saved.url === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = saved.url;
  _resetPodIdentityForTest();
  rmSync(dir, { recursive: true, force: true });
});

const row = (lastDay: string, siret = SIRET) => ({
  siret,
  lien_date_debut: "2026-01-01",
  lien_date_fin: lastDay,
});
const page = (...results: unknown[]) => ({ total: results.length, results });

function sourceSays(body: unknown, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  fetchStub.mockImplementation(async () => new Response(text, { status }));
}

const ask = (value = SIRET, scheme = "siret") =>
  checkFactOnline({ sourceId: "ademe_rge", subject: { scheme, value } });

async function checked(...results: unknown[]) {
  sourceSays(page(...results));
  const check = await ask();
  if (check.status !== "checked") throw new Error(JSON.stringify(check));
  return check;
}

describe("the RGE source", () => {
  it("found: until the end of the last day, in France", async () => {
    const { statement, proof } = await checked(
      row("2026-09-30"),
      row("2027-02-01"),
      row("2026-12-31")
    );
    const end = "2027-02-01T23:00:00.000Z";
    expect(statement).toMatchObject({
      factType: "fr.rge_label",
      claim: {
        label: "RGE",
        found: true,
        on: "2026-06-15",
        lastDay: "2027-02-01",
      },
      subject: { scheme: "siret", value: SIRET },
      claimedBy: "ADEME",
      validUntil: end,
    });
    expect(await verifyProof({ statement, proof })).toEqual({
      result: "valid",
      reason: "verified",
      method: "pod_check",
      subject: { scheme: "siret", value: SIRET },
      checkedAt: AT.toISOString(),
      validUntil: end,
    });
    const after = await verifyProof({ statement, proof, now: new Date(end) });
    expect(after).toMatchObject({ result: "invalid", reason: "expired" });
  });

  it("not found: a proven statement that says so, at that date", async () => {
    const { statement, proof } = await checked();
    expect(statement).toMatchObject({
      claim: { label: "RGE", found: false, on: "2026-06-15" },
      validUntil: null,
    });
    expect((await verifyProof({ statement, proof })).result).toBe("valid");
  });

  it("asks one host, https, no redirect, by SIRET or SIREN prefix", async () => {
    await checked();
    const [url, init, redirects, deps] = fetchStub.mock.calls[0]!;
    const asked = new URL(url);
    expect(asked.origin).toBe("https://data.ademe.fr");
    expect(asked.pathname).toContain("/liste-des-entreprises-rge-2/lines");
    expect(asked.searchParams.get("siret_eq")).toBe(SIRET);
    expect(asked.searchParams.get("lien_date_debut_lte")).toBe("2026-06-15");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(redirects).toBe(0);
    expect(deps.httpsOnly).toBe(true);
    expect(deps.isAllowedHost("data.ademe.fr")).toBe(true);
    expect(deps.isAllowedHost("evil.example")).toBe(false);

    await ask(SIREN, "siren");
    const bySiren = new URL(fetchStub.mock.calls[1]![0]);
    expect(bySiren.searchParams.get("siret_starts")).toBe(SIREN);
  });

  it.each<[string, unknown]>([
    ["not JSON", "<html>"],
    ["another shape", { total: 0 }],
    ["a count without its rows", { total: 3, results: [] }],
    ["a date that is not one", page(row("soon"))],
    ["another company's row", page(row("2027-02-01", "55210055400013"))],
    [
      "a certificate not begun",
      page({ ...row("2028-01-01"), lien_date_debut: "2026-07-01" }),
    ],
  ])("%s: unavailable, no receipt", async (_name, body) => {
    sourceSays(body);
    expect(await ask()).toEqual({
      status: "unavailable",
      reason: "not_understood",
    });
  });

  it("the list has moved (404): unavailable, never not found", async () => {
    // Even when the 404 carries what an empty list looks like.
    sourceSays(page(), 404);
    expect(await ask()).toEqual({ status: "unavailable", reason: "expired" });
  });

  it("down, too large or too slow: unavailable, no receipt", async () => {
    sourceSays("oops", 503);
    expect(await ask()).toEqual({ status: "unavailable", reason: "http_5xx" });

    sourceSays("x".repeat(70_000));
    expect(await ask()).toEqual({ status: "unavailable", reason: "too_large" });

    fetchStub.mockImplementation(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        })
    );
    const slow = ask();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await slow).toEqual({ status: "unavailable", reason: "timeout" });
  });
});

describe("the caller names a source and an identifier, nothing else", () => {
  const subject = { scheme: "siret", value: SIRET };

  it.each<[string, unknown, string]>([
    [
      "a claim of its own",
      { sourceId: "ademe_rge", subject, claim: { found: true } },
      "invalid_input",
    ],
    ["an unknown source", { sourceId: "mine", subject }, "unknown_source"],
    [
      "a wrong check digit",
      {
        sourceId: "ademe_rge",
        subject: { scheme: "siret", value: "73282932000075" },
      },
      "invalid_subject",
    ],
  ])("%s: refused, nothing asked", async (_name, input, reason) => {
    expect(await checkFactOnline(input as never)).toEqual({
      status: "refused",
      reason,
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it.each([
    ["siren", SIREN, true],
    ["siren", "732829321", false],
    ["siren", SIRET, false],
    ["siret", SIRET, true],
    ["siret", `${SIRET}&size=1`, false],
    // La Poste: digits that add up to a multiple of 5 instead.
    ["siret", "35600000009075", true],
    ["siret", "35600000009076", false],
    ["vat", SIREN, false],
  ])("%s %s: %s", (scheme, value, accepted) => {
    expect(isFrenchCompanyId({ scheme, value })).toBe(accepted);
  });
});

describe("the receipt", () => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const decode = (part: string) =>
    JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

  /** The receipt made again with other fields, signed with `key`. */
  function remake(
    receipt: string,
    change: { header?: object; payload?: object },
    key = podKey
  ) {
    const [header, payload] = receipt.split(".") as [string, string, string];
    const input = [
      encode({ ...decode(header), ...change.header }),
      encode({ ...decode(payload), ...change.payload }),
    ].join(".");
    const signature = crypto.sign("sha256", Buffer.from(input), {
      key,
      dsaEncoding: "ieee-p1363",
    });
    return `${input}.${signature.toString("base64url")}`;
  }

  async function issued() {
    const { statement, proof } = await checked(row("2027-02-01"));
    const receipt = proof.payload as string;
    const parts = receipt.split(".") as [string, string, string];
    const verdictOf = (payload: unknown) =>
      verifyProof({ statement, proof: { ...proof, payload } });
    return { statement, proof, receipt, parts, verdictOf };
  }

  it("is a compact ES256 JWS with its own typ", async () => {
    const { receipt, parts, verdictOf } = await issued();
    expect(decode(parts[0])).toMatchObject({
      alg: "ES256",
      typ: POD_RECEIPT_TYP,
    });
    expect(decode(parts[1])).toMatchObject({
      iss: ORIGIN,
      sourceId: "ademe_rge",
      checkedAt: AT.toISOString(),
      verdict: "found",
    });
    // `remake` makes a good receipt when it changes nothing, so the refusals
    // below come from what they change.
    expect((await verdictOf(remake(receipt, {}))).result).toBe("valid");
  });

  it.each<[string, object]>([
    ["claim", { claim: { label: "RGE", found: false } }],
    ["claimedBy", { claimedBy: "Me" }],
    ["validUntil", { validUntil: "2099-01-01T00:00:00.000Z" }],
    ["originalHash", { originalHash: "a".repeat(64) }],
    ["subject", { subject: { scheme: "siren", value: SIREN } }],
  ])("%s changed after it: invalid", async (_name, change) => {
    const { statement, proof } = await issued();
    const changed = { ...statement, ...change };
    expect(await verifyProof({ statement: changed, proof })).toMatchObject({
      result: "invalid",
      reason: "digest_mismatch",
    });
  });

  it("copied to another statement: invalid", async () => {
    const first = await issued();
    const second = await issued();
    expect(await first.verdictOf(second.receipt)).toMatchObject({
      result: "invalid",
      reason: "digest_mismatch",
    });
  });

  it("falsely signed: invalid", async () => {
    const { receipt, parts, verdictOf } = await issued();
    const [header, payload, signature] = parts;
    const flipped = Buffer.from(signature, "base64url");
    flipped[10] = flipped[10]! ^ 1;
    const edited = encode({ ...decode(payload), verdict: "not_found" });
    for (const bad of [
      `${header}.${payload}.${flipped.toString("base64url")}`,
      `${header}.${payload}.`,
      `${header}.${payload}.${signature}=`,
      `${header}.${edited}.${signature}`,
      // Another key that borrows this pod's key id.
      remake(receipt, {}, newKey()),
    ]) {
      expect(await verdictOf(bad)).toMatchObject({
        result: "invalid",
        reason: "bad_signature",
      });
    }
  });

  it("not a receipt: unknown", async () => {
    const { receipt, parts, verdictOf } = await issued();
    const unsigned = encode({ ...decode(parts[0]), alg: "none" });
    for (const bad of [
      `${unsigned}.${parts[1]}.`,
      remake(receipt, { header: { alg: "HS256" } }),
      remake(receipt, { header: { typ: "pod+jwt" } }),
      signPodJwt({ audience: ORIGIN, purpose: "is_delegation" }, {}),
      remake(receipt, { payload: { statementDigest: "short" } }),
      "x".repeat(5_000),
      { result: "valid" },
      undefined,
    ]) {
      expect(await verdictOf(bad)).toMatchObject({
        result: "unknown",
        reason: "malformed",
      });
    }
  });

  it("from another address: unknown", async () => {
    const { receipt, verdictOf } = await issued();
    const moved = { result: "unknown", reason: "issuer_changed" };
    const elsewhere = { payload: { iss: "https://other.synap.test" } };
    const other = remake(receipt, elsewhere);
    expect(await verdictOf(other)).toMatchObject(moved);
    process.env.PUBLIC_URL = "https://moved.synap.test";
    expect(await verdictOf(receipt)).toMatchObject(moved);
  });

  it("from another key, or when this pod has none: unknown", async () => {
    const { receipt, verdictOf } = await issued();
    const noKey = { result: "unknown", reason: "key_not_found" };
    usePodKey(newKey());
    expect(await verdictOf(receipt)).toMatchObject(noKey);
    process.env.SYNAP_POD_IDENTITY_KEY_FILE = path.join(dir, "absent.pem");
    _resetPodIdentityForTest();
    expect(await verdictOf(receipt)).toMatchObject(noKey);
    usePodKey(podKey);
    expect((await verdictOf(receipt)).result).toBe("valid");
  });
});
