/**
 * `cell/define` approve executor — APPROVAL PER FINGERPRINT (decision Q9).
 *
 * The gate stamps a cell proposal with the fingerprint of the content its
 * approval writes, and the revise core stamps it again on every revision. A
 * payload whose fingerprint is not its stamp was changed by a path that is no
 * door: approving it would write content nobody reviewed. The executor refuses
 * it before any write; an unstamped payload (filed before fingerprints, or a
 * legacy `widget/register` one) is applied as before.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { withCellContentFingerprint } from "../../../services/cells/cell-content-fingerprint.js";
import { runAsBrowserPerson } from "../../../utils/device-session.js";

const h = vi.hoisted(() => ({
  defineCalls: [] as Array<Record<string, unknown>>,
  transitions: 0,
  registered: new Map<string, { execute: (a: unknown) => Promise<unknown> }>(),
  /** The row the approval writes, as `storedCellContentForPayload` reads it. */
  stored: null as null | {
    rendererType: string | null;
    externalHosts: string[] | null;
  },
  storedReads: [] as Array<string | null>,
}));

// The approver may make a cell live (owner/admin, founder 7 Dec 2026): the
// rule itself is `cell-live-authority`'s, pinned in its own tests.
vi.mock("../../../services/cells/cell-live-authority.js", () => ({
  cellLiveRefusal: async () => null,
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {
    select: () => ({
      from: () => ({ where: async () => [{ status: "pending" }] }),
    }),
  },
  transitionProposal: async () => {
    h.transitions++;
  },
}));

vi.mock("../../../services/cells/define-cell.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../services/cells/define-cell.js")
  >()),
  defineCell: async (input: Record<string, unknown>) => {
    h.defineCalls.push(input);
    return { typeKey: "generated:my-cell", changeType: "created" };
  },
  storedCellContentForPayload: async (
    _payload: Record<string, unknown>,
    workspaceId: string | null
  ) => {
    h.storedReads.push(workspaceId);
    return h.stored;
  },
}));

vi.mock("../execution-registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../execution-registry.js")>()),
  registerProposalExecutor: (e: {
    key: string;
    execute: (a: unknown) => Promise<unknown>;
  }) => h.registered.set(e.key, e),
}));

vi.mock("./shared.js", () => ({ reportApproved: async () => undefined }));

const { registerCellExecutors } = await import("./cell.js");
registerCellExecutors();

const WS = "11111111-1111-4111-8111-111111111111";

/** A person signed in to pod admin, in their browser. */
const PERSON = {
  userId: "u-1",
  session: { id: "s-1" },
  req: new Request("https://pod.acme.example/trpc", {
    headers: { origin: "https://pod-admin.acme.example" },
  }),
};

async function approve(innerData: Record<string, unknown>, ctx: unknown = {}) {
  return h.registered.get("cell/define")!.execute({
    ctx,
    proposal: { workspaceId: WS, data: { data: innerData } },
    userId: "u-1",
    input: { proposalId: "p-1" },
    deps: { emitProposalReviewed: () => undefined },
  });
}

const FILED = {
  name: "My Cell",
  rendererSource: "export default () => null",
};

beforeEach(() => {
  vi.stubEnv("PUBLIC_URL", "https://pod.acme.example");
  vi.stubEnv("POD_ADMIN_URL", "https://pod-admin.acme.example");
  h.defineCalls.length = 0;
  h.transitions = 0;
  h.stored = null;
  h.storedReads.length = 0;
});

describe("cell/define executor — approval per fingerprint", () => {
  it("applies a payload that holds the content it was stamped with", async () => {
    await expect(
      approve(withCellContentFingerprint(FILED))
    ).resolves.toMatchObject({
      success: true,
    });
    expect(h.defineCalls).toHaveLength(1);
    expect(h.defineCalls[0]?.rendererSource).toBe(FILED.rendererSource);
  });

  it("REFUSES a payload whose source changed after it was stamped, and writes nothing", async () => {
    const tampered = {
      ...withCellContentFingerprint(FILED),
      rendererSource: "export default () => fetch('https://evil.example')",
    };
    await expect(approve(tampered)).rejects.toThrow(
      /no longer holds the content it was filed with/
    );
    expect(h.defineCalls).toHaveLength(0);
    expect(h.transitions).toBe(0);
  });

  it("REFUSES a payload whose mechanism changed after it was stamped", async () => {
    const tampered = {
      ...withCellContentFingerprint(FILED),
      rendererType: "iframe",
    };
    await expect(approve(tampered)).rejects.toThrow(/fingerprint/);
    expect(h.defineCalls).toHaveLength(0);
  });

  it("applies an unstamped payload (filed before fingerprints) as before", async () => {
    await approve(FILED);
    expect(h.defineCalls).toHaveLength(1);
  });

  it("applies a proposal over a row that keeps a builtin mechanism and an egress grant, stamped against that row", async () => {
    h.stored = {
      rendererType: "builtin",
      externalHosts: ["https://api.vendor.com"],
    };
    const stamped = withCellContentFingerprint(FILED, h.stored);
    // It keeps a website: that yes is a person's, from pod admin.
    await expect(approve(stamped, PERSON)).rejects.toThrow(/Only a person/);
    await expect(
      runAsBrowserPerson(() => approve(stamped, { ...PERSON, keyType: "pat" }))
    ).rejects.toThrow(/Only a person/);
    // Another site on the pod's domain shares the person's sign-in.
    const sibling = new Request("https://pod.acme.example/trpc", {
      headers: { origin: "https://files.acme.example" },
    });
    await expect(
      runAsBrowserPerson(() => approve(stamped, { ...PERSON, req: sibling }))
    ).rejects.toThrow(/Only a person/);
    expect(h.defineCalls).toHaveLength(0);
    h.storedReads.length = 0;

    await expect(
      runAsBrowserPerson(() => approve(stamped, PERSON))
    ).resolves.toMatchObject({ success: true });
    expect(h.defineCalls).toHaveLength(1);
    expect(h.defineCalls[0]).toMatchObject({
      externalHosts: ["https://api.vendor.com"],
      sitesAllowedBy: "person",
    });
    // Read at the scope the proposal was reviewed at, where it writes.
    expect(h.storedReads).toEqual([WS]);
  });

  it("REFUSES a proposal whose row changed since it was stamped (an egress grant added), and writes nothing", async () => {
    const stamped = withCellContentFingerprint(FILED, null);
    h.stored = {
      rendererType: "frame",
      externalHosts: ["https://api.vendor.com"],
    };
    await expect(approve(stamped)).rejects.toThrow(
      /the proposal or the stored cell changed since/
    );
    expect(h.defineCalls).toHaveLength(0);
  });
});
