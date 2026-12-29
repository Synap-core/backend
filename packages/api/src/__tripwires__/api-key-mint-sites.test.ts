/**
 * TRIPWIRE — every file that MINTS an API key is known, with a reason.
 *
 * WHY (2026-10-06 centralisation audit). Revocation has ONE door
 * (`revokeApiKeys`); minting has never had one. The audit counted 18 call
 * sites in 11 files, and four of them were privilege escalations nobody had
 * reviewed as mint doors (`/keys/rotate-cli` widening any key, `POST
 * /agent-users` minting a sibling agent's key…). A mint path that appears
 * without anyone deciding it should exist is how that happened.
 *
 * HOW (derived, not hand-listed): walk `packages/api/src`, `apps/api/src`,
 * `packages/database/src` (tests skipped) and collect every file that calls a
 * mint primitive — a raw `.insert(apiKeys)` / `INSERT INTO api_keys`, the
 * repository's `create`/`rotate`, `generateApiKey`, `mintHubInboundKey`,
 * `createAndVerify{Service,HubInbound}Key`, `provisionSurfaceAgentKey`,
 * `createNamedAgent`, `createKeyOwingFact`, its store's `keys.store.create`. That derived set must EQUAL the keys of `MINT_SITES`:
 *  - a NEW minting file fails until someone adds it here with its reason (and,
 *    for an agent-reachable door, its agent-caller rule);
 *  - a file that STOPPED minting fails until its entry is removed, so the list
 *    never grows stale and never vouches for code that is gone.
 *
 * WHAT IT DOES NOT SEE (stated): granularity is the FILE, not the call site —
 * a second mint added inside an allowlisted file passes. A primitive imported
 * under another name, or a mint built from a variable table, is invisible.
 * When the W1 `grants` record lands, the mint primitives are where it is
 * written, and this list is what it must cover.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../..");
const ROOTS = ["packages/api/src", "apps/api/src", "packages/database/src"].map(
  (r) => join(REPO, r)
);
const SKIP = new Set(["node_modules", "dist", "__tests__", "__tripwires__"]);

/** Every file that mints, and why it may. */
const MINT_SITES: Record<string, string> = {
  "packages/database/src/repositories/api-key-repository.ts":
    "PRIMITIVE — ApiKeyRepository.create / .rotate (raw insert).",
  "packages/api/src/services/api-keys.ts":
    "PRIMITIVE — apiKeyService.generateApiKey (raw insert) + scheduled rotation.",
  "packages/api/src/services/hub-integration-registration.ts":
    "PRIMITIVE — mintHubInboundKey (hub_inbound keys for integrations).",
  "packages/api/src/services/external-registration.ts":
    "createAndVerify{HubInbound,Service}Key — mint then self-verify.",
  "packages/api/src/services/agent-identity-service.ts":
    "provisionSurfaceAgentKey (the agent door) + createNamedAgent.",
  "packages/api/src/routers/api-keys.ts":
    "tRPC apiKeys.* — human session; governed (apiKey/create) for agents; pod-admin system/service keys.",
  "packages/api/src/routers/hub-protocol/rest/setup.ts":
    "/setup/agent, /setup/service (refuses agent keys), /setup/external-user (sub-token subset).",
  "packages/api/src/services/machine-connect.ts":
    "the device door (MACHINE-IDENTITY-PLAN W2): mints the computer's user_pat (AI — read & propose grant) ONLY at collection by the device code, after a signed-in person approved (tRPC refuses any key or agent caller); hosted agents mint through provisionSurfaceAgentKey.",
  "packages/api/src/routers/hub-protocol/rest/mcp-redeem.ts":
    "/mcp/redeem — CP-asserted one-time code → provisionSurfaceAgentKey.",
  "packages/api/src/services/agent-add.ts":
    "agent_add (0498, decision 6d3306dd): a signed-in person adds an agent to their OWN computer (machines.addAgent, proof of presence; tRPC refuses any key, an AI asks through agent/connect); the agent's key is minted ONLY when that computer's host runner collects it, once, while it runs the job (claimed before the mint) → provisionSurfaceAgentKey.",
  "packages/api/src/routers/oauth/routes.ts":
    "OAuth /token — an MCP (DCR) client's authorization code → provisionSurfaceAgentKey; a pod app's code or refresh token (PB3, refresh.ts) goes to app-connect's mintAppOAuthAccessKey (which hands every pod app to app-person-token's mintPodAppPersonToken).",
  "packages/api/src/routers/hub-protocol/rest/agent-users.ts":
    "POST /agent-users — human session only; 403 for an agent key (2026-10-06).",
  "packages/api/src/services/app-connect.ts":
    "issueKey — behind POST /apps/:id/key AND tRPC apps.issueKey (App Connect, one service). Runs ONLY after the app/connect proposal is approved; owner-only; refuses an agent principal (else an agent key owned by the same human would pass the owner test) AND a grant-bound key (an app key must never mint app keys); mints the app's user_pat and attaches one grant per approved workspace (client_id = app.public_id). mintAppOAuthAccessKey — behind OAuth /token for a pod app (CIMD client) only: it mints nothing itself, it routes every pod app to app-person-token's door (a token held by the person who consented; founder 2026-11-12).",
  "packages/api/src/services/app-person-token.ts":
    "The ONE door for a key HELD BY THE PERSON (key_type app_person), reached ONLY from OAuth /token. mintAppPersonToken — \"Sign in with Synap\": an `app_…` client (a live app its owner APPROVED, redirect_uri the owner registered, PKCE, single-use code); 30 days; attaches the consented ∩ approved ∩ reachable grant (client_id = the app). mintPodAppPersonToken — a SYNAP pod app (CIMD client_id on an exact https://<id>.synap.live origin, isSynapApp, re-checked here), at a code exchange or a refresh of the person's OWN connection: 1 h, the connection's key slot, attaches its approval ∩ the person's reach (client_id = the connection). Never an agent's key; both refuse a non-human holder.",
  "packages/api/src/services/owing-key-create.ts":
    "PRIMITIVE — createKeyOwingFact + owingKeyStore: the key row and its announced fact, for the doors on this list.",
  "packages/api/src/services/person-key-mint.ts":
    "mintPersonKey — the ONE mint of a person's own key (user_pat, the person's own grant): apiKeys.create after its gate (a session; an agent's create proposes), and a CLI key request at collection, ONLY after the person approved it signed in (services/key-requests.ts; the requesting computer never decides, keys plan Decision 4).",
  "packages/api/src/routers/hub-protocol/rest/keys.ts":
    "/keys/rotate-cli — hub_inbound read+write keys only, keeps expiry (2026-10-06).",
  "apps/api/src/routers/provision-hub-key-mint.ts":
    "is_internal key behind a CP-signed JWT.",
  "packages/database/src/scripts/init-hub-keys.ts":
    "Operator bootstrap script, raw SQL (no HTTP door).",
};

/** A call to a mint primitive — never its own definition. */
const MINT_CALL =
  /\.insert\(apiKeys\)|INSERT INTO api_keys|\.generateApiKey\(|apiKeyRepo\w*\.(?:create|rotate)\(|ApiKeyRepository\([^)]*\)\.(?:create|rotate)\(|(?<!function )\b(?:mintHubInboundKey|createAndVerifyServiceKey|createAndVerifyHubInboundKey|provisionSurfaceAgentKey|createNamedAgent|createKeyOwingFact)\(|\bkeys\.store\.create\(/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

/** Comments blanked so prose naming a primitive is not a mint. */
function codeLines(src: string): string[] {
  return stripComments(src, "ts").split("\n");
}

const minting = new Set<string>();
let scanned = 0;
for (const root of ROOTS) {
  for (const file of walk(root)) {
    scanned++;
    if (codeLines(readFileSync(file, "utf8")).some((l) => MINT_CALL.test(l))) {
      minting.add(relative(REPO, file));
    }
  }
}

describe("API-key mint sites are known", () => {
  it("scans real code and recognises a mint (non-vacuity)", () => {
    expect(scanned).toBeGreaterThan(200);
    expect(minting.size).toBeGreaterThanOrEqual(10);
    expect(MINT_CALL.test("await db.insert(apiKeys).values({")).toBe(true);
    expect(MINT_CALL.test("await createNamedAgent({ name })")).toBe(true);
    expect(MINT_CALL.test("const row = await keys.store.create(")).toBe(true);
    expect(MINT_CALL.test("export async function createNamedAgent(")).toBe(
      false
    );
  });

  it("every minting file is on the list (no NEW mint door)", () => {
    const unlisted = [...minting].filter((f) => !(f in MINT_SITES)).sort();
    expect(
      unlisted,
      "A new file mints API keys. Decide whether it should exist, how an agent caller is treated, and add it to MINT_SITES with its reason."
    ).toEqual([]);
  });

  it("every listed file still mints (no STALE entry)", () => {
    const stale = Object.keys(MINT_SITES)
      .filter((f) => !minting.has(f))
      .sort();
    expect(stale, "Remove entries for files that no longer mint.").toEqual([]);
  });
});

/**
 * F7 (pre-launch audit, 2026-10-28) — a privileged scope (`PRIVILEGED_MINT_SCOPES`)
 * reaches a key only through the ONE rule in `services/privileged-mint.ts`:
 * the minter is a pod admin with a fresh sign-in. The tRPC mint doors took any
 * scope in `API_KEY_SCOPES`, so a member minted `setup.agent` and acted as any
 * other human. Every minting file (the derived set above) is classified here:
 *  - RULE: it takes CALLER-DECLARED scopes, so it runs the rule at least as
 *    often as it has doors (`calls` counts the rule's door-level calls);
 *  - otherwise the string says where its scopes come from and why no caller
 *    can name a privileged one.
 * A new minting file fails the key-set check until someone decides which.
 *
 * NOT COVERED (stated): a COUNT per file, so a call that guards a different
 * door than the one added passes; "server-chosen" is a review decision.
 */
type PrivilegedRule = { rule: RegExp; calls: number } | string;
const PRIVILEGED_SCOPE_RULE: Record<keyof typeof MINT_SITES, PrivilegedRule> = {
  "packages/database/src/repositories/api-key-repository.ts":
    "PRIMITIVE — mints the scopes its caller hands it; each caller is held here.",
  "packages/api/src/services/api-keys.ts":
    "PRIMITIVE + scheduled rotation, which re-mints a key's STORED scopes; the privileged doors re-check the holder at use (`setupAgentKeyIsOperator`, `providerWriteRefusal`).",
  "packages/api/src/services/hub-integration-registration.ts":
    "PRIMITIVE — INTEGRATION_HUB_SCOPES, fixed per integration, none privileged.",
  "packages/api/src/services/external-registration.ts":
    "PRIMITIVE — mints the scopes its caller hands it; each caller is held here.",
  "packages/api/src/services/agent-identity-service.ts":
    "provisionSurfaceAgentKey mints SETUP_AGENT_HUB_SCOPES or its caller's list: setup.ts (rule below) and OAuth /token + /mcp/redeem, whose list comes only from mapCpScopesToPodScopes (drops every privileged scope). createNamedAgent: fixed read+write.",
  "packages/api/src/routers/api-keys.ts": {
    // create, rotate, createForWorkspace (+ the integration door: fixed
    // scopes; createSystemKey / adminCreateServiceKey: podAdminProcedure +
    // requireFreshAuthentication, the rule itself).
    rule: /\bassertMayMintScopes\(/,
    calls: 3,
  },
  "packages/api/src/routers/hub-protocol/rest/setup.ts": {
    // /setup/agent extraScopes + /setup/service scopes (isPrivilegedMintScope),
    // and both doors' `setup.agent` operator key (setupAgentKeyIsOperator).
    rule: /\b(?:isPrivilegedMintScope|setupAgentKeyIsOperator)\(/,
    calls: 4,
  },
  "packages/api/src/services/machine-connect.ts":
    'SETUP_AGENT_HUB_SCOPES + `box.runner` only when the person turned on "Runs scripts", and `host.runner` only when they turned on "Installs from the pod", for their OWN computer (server-chosen).',
  "packages/api/src/routers/hub-protocol/rest/mcp-redeem.ts":
    "scopes from the consent code, through mapCpScopesToPodScopes (drops every privileged scope).",
  "packages/api/src/services/agent-add.ts":
    "provisionSurfaceAgentKey with no scopes given: SETUP_AGENT_HUB_SCOPES (server-chosen, none privileged).",
  "packages/api/src/routers/oauth/routes.ts":
    "the OAuth `scope` parameter, through mapCpScopesToPodScopes (drops every privileged scope); app keys: server-chosen.",
  "packages/api/src/routers/hub-protocol/rest/agent-users.ts":
    "createNamedAgent: fixed read+write.",
  "packages/api/src/services/app-connect.ts":
    "server-chosen: hub-protocol read/write from what was approved.",
  "packages/api/src/services/app-person-token.ts":
    "server-chosen: APP_PERSON_SCOPES or hub-protocol.read.",
  "packages/api/src/services/owing-key-create.ts":
    "PRIMITIVE — mints the scopes its caller hands it; each caller is held here.",
  "packages/api/src/services/person-key-mint.ts":
    "PRIMITIVE — mints the scopes its caller hands it: apiKeys.create (rule above, run on the derived scopes) and a CLI key request (services/key-requests.ts), whose scopes are derived from `uses`, and no use derives a privileged scope (types grants/key-uses.test.ts).",
  "packages/api/src/routers/hub-protocol/rest/keys.ts":
    "INTEGRATION_HUB_SCOPES.cli, fixed, none privileged.",
  "apps/api/src/routers/provision-hub-key-mint.ts":
    "fixed hub-protocol read+write (the IS key, behind a CP-signed JWT).",
  "packages/database/src/scripts/init-hub-keys.ts":
    "operator bootstrap script on the host (no HTTP door).",
};

describe("privileged scopes reach a key only through the one rule (F7)", () => {
  it("every minting file is classified, and nothing else", () => {
    expect(Object.keys(PRIVILEGED_SCOPE_RULE).sort()).toEqual(
      Object.keys(MINT_SITES).sort()
    );
  });

  it("each RULE file runs the rule at every caller-declared door", () => {
    const short: string[] = [];
    let ruled = 0;
    for (const [file, entry] of Object.entries(PRIVILEGED_SCOPE_RULE)) {
      if (typeof entry === "string") continue;
      ruled++;
      const calls = codeLines(readFileSync(join(REPO, file), "utf8")).filter(
        (l) => entry.rule.test(l) && !/\bfunction\s/.test(l)
      ).length;
      if (calls < entry.calls)
        short.push(`${file}: ${calls} rule calls for ${entry.calls} doors`);
    }
    expect(ruled).toBeGreaterThanOrEqual(2);
    expect(
      short,
      "A door that mints caller-declared scopes must run the privileged-scope rule (services/privileged-mint.ts)."
    ).toEqual([]);
  });

  it("the OAuth/MCP scope funnel drops privileged scopes", () => {
    const src = codeLines(
      readFileSync(
        join(REPO, "packages/api/src/routers/oauth/config.ts"),
        "utf8"
      )
    ).join("\n");
    expect(src).toMatch(/!isPrivilegedMintScope\(normalized\)/);
  });
});

/**
 * P2b — an AI's key always carries its limits. Files that mint an AGENT's key
 * through a raw primitive (not `provisionSurfaceAgentKey` / `createNamedAgent`,
 * which attach it themselves), with how many such mints they hold. Each must
 * attach the agent's grant at least that many times (`attachAgentKeyGrant`,
 * or `attachGrantOrRevoke` inside the agent-identity service).
 *
 * NOT COVERED (stated): which mints are agent keys is a review decision made
 * here; granularity is a COUNT per file, so an attach that guards a different
 * mint than the one added passes. A file absent from this map mints no agent
 * key by its own primitive (the `is_internal` IS key in provision.ts is the
 * IS's service key, owned by "system", not an agent).
 */
// The bundled-agent provisioning doors (intelligenceRegistry.provisionAgent /
// rotateAgentKey, intelligence.provisionService, the CP activate-addon, the
// provision-agent script) were removed with OpenClaw (2026-10-14): every other
// agent key goes through the agent door, so one raw agent-key minter is left.
const AGENT_KEY_MINTS: Partial<Record<keyof typeof MINT_SITES, number>> = {
  "packages/api/src/services/agent-identity-service.ts": 2,
};
const ATTACH_CALL = /\b(?:attachAgentKeyGrant|attachGrantOrRevoke)\(/;

describe("every agent key minted by a raw primitive carries its grant", () => {
  it("each agent-key mint file attaches the grant as often as it mints", () => {
    expect(Object.keys(AGENT_KEY_MINTS).length).toBeGreaterThanOrEqual(1);
    expect(ATTACH_CALL.test("await attachAgentKeyGrant({")).toBe(true);
    const short: string[] = [];
    for (const [file, mints] of Object.entries(AGENT_KEY_MINTS)) {
      const lines = codeLines(readFileSync(join(REPO, file), "utf8"));
      const attaches = lines.filter((l) => ATTACH_CALL.test(l)).length;
      expect(minting.has(file), `${file} must still mint`).toBe(true);
      if (attaches < mints!)
        short.push(`${file}: ${attaches} attach for ${mints} agent mints`);
    }
    expect(
      short,
      "Attach the agent's grant after each mint (attachAgentKeyGrant)."
    ).toEqual([]);
  });
});

/**
 * P5 — deny by default: a key with NO grant row may touch nothing, so EVERY
 * mint attaches one. For each minting file (the derived set above) that is not
 * a PRIMITIVE, the attaches must be at least as many as the mints:
 *   - mints   = MINT_CALL lines, minus calls to a primitive that attaches
 *               itself (`provisionSurfaceAgentKey`, `createNamedAgent` — the
 *               agent door — and `.rotate(`, which carries the old key's grants);
 *   - attaches = `attach{Grant,Grants}OrRevoke`, `attachFullAccessGrant`,
 *               `attachAgentKeyGrant`, `carryOver`, or a raw `INSERT INTO
 *               grants` in the same statement (operator script). NOT
 *               `.attachMany(`: it also edits a live key's grants, and counting
 *               it let a removed mint attach pass (negative control, P5).
 * A PRIMITIVE mints for its callers, which are minting files themselves and
 * so are held to the rule — the coverage is transitive.
 *
 * NOT COVERED (stated): granularity is a COUNT per file, so an attach that
 * guards a different mint than the one added passes, and an attach on a path
 * the mint does not reach is counted. Self-attaching primitives are trusted by
 * name; `agent-identity-service.ts` is itself counted (its two raw mints).
 */
const PRIMITIVES = new Set([
  "packages/database/src/repositories/api-key-repository.ts",
  "packages/api/src/services/api-keys.ts",
  "packages/api/src/services/hub-integration-registration.ts",
  "packages/api/src/services/external-registration.ts",
  "packages/api/src/services/owing-key-create.ts",
]);
// A rotate carries the old key's grants over, however its repository is
// reached (`apiKeyRepo.rotate(`, or one built on the write's transaction).
const SELF_ATTACHING_MINT =
  /\b(?:provisionSurfaceAgentKey|createNamedAgent)\(|apiKeyRepo\w*\.rotate\(|ApiKeyRepository\([^)]*\)\.rotate\(/;
const GRANT_ATTACH =
  /\b(?:attachGrantOrRevoke|attachGrantsOrRevoke|attachFullAccessGrant|attachAgentKeyGrant|carryOver)\(|INSERT INTO grants/;

/** [mints, attaches] in one file's code lines (definitions excluded). */
function mintAndAttachCounts(src: string): [number, number] {
  const lines = codeLines(src).filter((l) => !/\bfunction\s/.test(l));
  const mints = lines.filter(
    (l) => MINT_CALL.test(l) && !SELF_ATTACHING_MINT.test(l)
  ).length;
  return [mints, lines.filter((l) => GRANT_ATTACH.test(l)).length];
}

describe("every mint attaches a grant (P5 — deny by default)", () => {
  it("the rule can see a mint and an attach (non-vacuity)", () => {
    expect(
      mintAndAttachCounts(
        "const k = await apiKeyRepo.create({});\nawait attachFullAccessGrant({});"
      )
    ).toEqual([1, 1]);
    expect(
      mintAndAttachCounts("const k = await apiKeyRepo.create({});")
    ).toEqual([1, 0]);
    expect(
      mintAndAttachCounts("const k = await provisionSurfaceAgentKey({});")
    ).toEqual([0, 0]);
    for (const p of PRIMITIVES) expect(minting.has(p), p).toBe(true);
  });

  it("each minting file attaches at least as often as it mints", () => {
    const checked = [...minting].filter((f) => !PRIMITIVES.has(f));
    expect(checked.length).toBeGreaterThanOrEqual(10);
    let mintsSeen = 0;
    const short: string[] = [];
    for (const file of checked) {
      const [mints, attaches] = mintAndAttachCounts(
        readFileSync(join(REPO, file), "utf8")
      );
      mintsSeen += mints;
      if (attaches < mints)
        short.push(`${file}: ${attaches} attach for ${mints} mints`);
    }
    // 16 since the doors that announce their key are seen too (2026-12-28).
    expect(mintsSeen).toBeGreaterThanOrEqual(16);
    expect(
      short,
      "Attach a grant after each mint — a key with no grant touches nothing. Use attachFullAccessGrant for a key that is its holder's own full reach."
    ).toEqual([]);
  });

  it("the repository's rotation carries the grants it is trusted for", () => {
    expect(
      readFileSync(
        join(REPO, "packages/database/src/repositories/api-key-repository.ts"),
        "utf8"
      )
    ).toMatch(/carryOver\(/);
  });
});

/**
 * Hard DELETEs of api_keys rows bypass the revoke door and its cache drop: a
 * deleted ACTIVE key keeps validating from the verification cache for up to
 * 30s. Each file that hard-deletes must say why that is safe.
 */
const DELETE_SITES: Record<string, string> = {
  "packages/api/src/routers/api-keys.ts":
    "apiKeys.delete removes an already-REVOKED key only (refuses an active one).",
  "packages/api/src/routers/system.ts":
    "User delete — revokeApiKeys(tx) runs first, then the rows are removed.",
  "apps/api/src/routers/provision-hub-key-mint.ts":
    "IS re-provision — revokeApiKeys runs first, then the replaced rows are removed.",
  "packages/database/src/repositories/api-key-repository.ts":
    "ApiKeyRepository.delete — no caller today; route a new caller through revokeApiKeys first.",
  "packages/api/src/services/agents-of-person.ts":
    "removeAgentsOfPerson (account deletion, removal from the pod) — revokeApiKeys(tx) runs first, then the agents' rows are removed.",
  "packages/api/src/services/app-key-slot.ts":
    "sweepDeadOAuthKeys (PB3 GC) — deletes a pod app connection's DEAD keys only: already REVOKED, or EXPIRED, which the verification cache never serves (api-keys.ts re-checks expiry on a hit); the newest two of each sign-in are kept a day; their grants cascade.",
};
const DELETE_CALL = /\.delete\(apiKeys\)|DELETE FROM api_keys/;
const deleting = new Set<string>();
for (const root of ROOTS) {
  for (const file of walk(root)) {
    if (codeLines(readFileSync(file, "utf8")).some((l) => DELETE_CALL.test(l)))
      deleting.add(relative(REPO, file));
  }
}

describe("API-key hard deletes are known", () => {
  it("finds the delete sites (non-vacuity)", () => {
    expect(deleting.size).toBeGreaterThanOrEqual(3);
  });

  it("every hard-deleting file is on the list, and every entry still deletes", () => {
    expect([...deleting].sort()).toEqual(Object.keys(DELETE_SITES).sort());
  });

  it("the active-key deleters revoke through the door first", () => {
    for (const f of [
      "packages/api/src/routers/system.ts",
      "apps/api/src/routers/provision-hub-key-mint.ts",
    ]) {
      expect(readFileSync(join(REPO, f), "utf8")).toMatch(/revokeApiKeys\(/);
    }
  });
});
