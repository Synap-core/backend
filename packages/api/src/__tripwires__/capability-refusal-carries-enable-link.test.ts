/**
 * TRIPWIRE — every APPROVAL-CLASS capability refusal must carry an enable-link.
 *
 * Measured on the live pod (2026-09-03): 0 of 11 capability containers approved,
 * so every verb read `granted:false` / `effectiveExecMode:"propose"` and nothing
 * in the product could run. The mechanism to fix that already existed; what was
 * missing was the SIGNAL — a refusal that says "not enabled" and hands the agent
 * no way to tell the human WHAT to enable and WHERE is a dead end, and a dead end
 * is what an agent relays to the user as "the pod cannot do this".
 *
 * Derived, not hand-listed. The refusal set is discovered by parsing
 * `execute-capability.ts`'s own source for every `return` of a `kind: "deny"`
 * object, then classifying each by its REASON text. A new approval-class refusal
 * added tomorrow is therefore in scope automatically — the failure mode a
 * hand-maintained list has (and that this repo has already been bitten by: a
 * comparator reading four fields while the applier wrote ten).
 *
 * DELIBERATELY OUT OF SCOPE: a deny whose reason is not about approval/grant/
 * enablement. The run-time-connection-selector refusal ("runs as a code skill and
 * does not support run-time connection selection") is a CONFIGURATION refusal, not
 * a governance one; forcing an "Enable X" hint onto it would name the wrong fix,
 * which is exactly the approve-vs-connect collapse this work exists to prevent.
 * The class predicate — not a list of files — is what keeps that judgement
 * reviewable. So is the run refused at filing by the one filing check
 * (`can-apply.ts`, mapped by `filingRefusalOf`): its reason is opaque here, so
 * it is exempt only while the check's `capability.run` entry PROVES it refuses
 * through the proven filing checks alone (`recipeRunRefusalAtFiling`, and
 * `libraryAddRefusalAtFiling` for `library.add`), and builtin-verbs.ts PROVES
 * each one refuses only with configuration codes (`recipeFilingExemption`); a
 * code that reads approval-class, maps to a governance failure class, or an
 * entry that refuses any other way puts it back in scope.
 *
 * What it does NOT cover: the recipe refusal's message TEXT is not classified
 * (an UNKNOWN_RECIPE sentence may say "approved version", which is accurate:
 * the fix it names is an update request, not enabling). The code is the class.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { capabilityNextAction } from "../services/capabilities/capability-enable-link.js";

const here = dirname(fileURLToPath(import.meta.url));
const API_SRC = join(here, "..");

const EXECUTE = join(API_SRC, "services/capabilities/execute-capability.ts");
const REGISTRY = join(API_SRC, "services/capabilities/capability-registry.ts");
const MCP_HANDLER = join(API_SRC, "routers/mcp/handlers/capability.ts");
const HUB_EXECUTE = join(
  API_SRC,
  "routers/hub-protocol/rest/capabilities-execute.ts"
);

const WHY_IT_MATTERS =
  "A capability refusal that says 'not granted / not approved' without an " +
  "enable-link is a dead end: the agent knows the cause and cannot act on it, " +
  "and the human never learns which capability to enable or where. Attach " +
  "`enable` by resolving `resolveRefusalBlock({ reason: 'enable' })` (or " +
  "`'connect'` for a dead account — they are DIFFERENT fixes and must not be " +
  "collapsed). See services/capabilities/capability-enable-link.ts.";

/** The reason texts that make a refusal approval-class. */
const APPROVAL_CLASS = /\b(approv|enabl|grant)/i;

/**
 * Is this deny in scope — i.e. could it be a "not granted / not approved"
 * refusal?
 *
 * FAIL-CLOSED on an opaque reason. The DOMINANT refusal on this door is
 * `reason: decision.reason` — the gate's own text, which lives in
 * `@synap/capability-gate` and includes "installed but not yet enabled". A
 * scanner cannot read it from here, and the first version of this tripwire
 * therefore classified it OUT of scope and stayed green while the link was
 * stripped from the single most important path (caught by the RED run, my miss).
 * So: a reason the scanner cannot PROVE is non-governance is in scope.
 *
 * Out of scope is only an explicit string/template literal with no approval,
 * grant or enablement words in it — e.g. the run-time-connection-selector
 * refusal, which is a configuration refusal and would be mislabelled by an
 * "Enable X" hint.
 */
function isRefusalInScope(literal: string): boolean {
  // A person's "Never" (`reasonCode: DENIED_BY_RULE`, 0381) is a governance
  // refusal no enabling lifts: an "Enable X" hint would name the wrong fix.
  if (/reasonCode:\s*DENIED_BY_RULE\b/.test(literal)) return false;
  // A TRIAL run's write (the rule lab, `reasonCode: TRIAL_RUN_WRITE_REFUSED`)
  // is refused by design: nothing to enable, so no enable-link either.
  if (/reasonCode:\s*TRIAL_RUN_WRITE_REFUSED\b/.test(literal)) return false;
  // A run refused AT FILING (the one filing check, `filingRefusalOf`): its
  // reason is the run's own sentence, opaque here, but its codes are PROVEN
  // configuration codes (`recipeFilingExemption`). The capability is already
  // enabled; an "Enable X" link would name the wrong fix.
  if (isRecipeFilingRefusal(literal) && recipeFilingExemption().ok)
    return false;
  if (APPROVAL_CLASS.test(literal)) return true;
  const reason = /reason:\s*([\s\S]*?)(?:,\n|\n\s*\})/.exec(literal)?.[1] ?? "";
  const isLiteralText = /^\s*[`"']/.test(reason);
  return !isLiteralText;
}

const BUILTIN_VERBS = join(API_SRC, "services/capabilities/builtin-verbs.ts");
const CAN_APPLY = join(API_SRC, "services/proposals/can-apply.ts");

/**
 * The failure classes (`@synap-core/types/failures`) that name a CONFIGURATION
 * fix: the ask is wrong, or what it points at is not there. `permission`,
 * `auth`, `no_connection`, `not_connected` are governance or connection fixes
 * and are deliberately absent.
 */
const CONFIGURATION_CLASSES = new Set([
  "validation",
  "conflict",
  "target_missing",
  "missing_field",
]);

/**
 * Is this deny the run's FILING refusal? Its reason and code must both read
 * the value `filingRefusalOf` returned (the one filing check's refusal, thrown
 * by `createPendingProposal`): the nearest `const <name> = [await] <fn>(`
 * before the deny names that function. A deny reading any other
 * `<name>.reasonCode` is not exempted.
 */
function isRecipeFilingRefusal(
  literal: string,
  src: string = readFileSync(EXECUTE, "utf-8")
): boolean {
  const code = /reasonCode:\s*(\w+)\.reasonCode\b/.exec(literal)?.[1];
  if (!code) return false;
  if (!new RegExp(`reason:\\s*${code}\\.message\\b`).test(literal))
    return false;
  const at = src.indexOf(literal);
  if (at === -1) return false;
  const binds = [
    ...src
      .slice(0, at)
      .matchAll(new RegExp(`const ${code} = (?:await )?(\\w+)\\(`, "g")),
  ];
  return binds.at(-1)?.[1] === "filingRefusalOf";
}

/**
 * The filing checks the one filing check's `capability.run` entry may refuse
 * through, each with the set it gates on and the variable it refuses with.
 */
const FILING_CHECKS = [
  {
    fn: "recipeRunRefusalAtFiling",
    set: "RECIPE_REFUSED_AT_FILING",
    refusal: "planned",
  },
  {
    fn: "libraryAddRefusalAtFiling",
    set: "LIBRARY_ADD_REFUSED_AT_FILING",
    refusal: "refusal",
  },
] as const;

/**
 * Proves, from builtin-verbs.ts's own source, that each filing check of
 * {@link FILING_CHECKS} only refuses with configuration codes: it returns
 * `null` for any code not in its set, and every member of that set (a) has no
 * approval, grant or enablement word and (b) maps, in `RECIPE_REFUSAL_CLASS`
 * or `LIBRARY_ADD_REFUSAL_CLASS`, to a configuration class. Any failed proof
 * drops the exemption, so the deny falls back in scope and the enable-link
 * assertion goes red.
 */
function recipeFilingExemption(): { ok: boolean; problems: string[] } {
  const src = readFileSync(BUILTIN_VERBS, "utf-8");
  const problems: string[] = [];
  const classOf = new Map<string, string>();
  for (const name of ["RECIPE_REFUSAL_CLASS", "LIBRARY_ADD_REFUSAL_CLASS"]) {
    const map = new RegExp(
      `const ${name}: Record<string, FailureErrorClass> = \\{([^}]*)\\}`
    ).exec(src);
    if (!map) problems.push(`${name} not found`);
    for (const m of (map?.[1] ?? "").matchAll(/(\w+):\s*"(\w+)"/g))
      if (!classOf.has(m[1]!)) classOf.set(m[1]!, m[2]!);
  }
  for (const check of FILING_CHECKS) {
    const set = new RegExp(
      `const ${check.set}: ReadonlySet<string> = new Set\\(\\[([^\\]]*)\\]\\)`
    ).exec(src);
    const codes = [...(set?.[1] ?? "").matchAll(/"([A-Z_]+)"/g)].map(
      (m) => m[1]!
    );
    if (codes.length === 0) problems.push(`${check.set} not found or empty`);
    for (const code of codes) {
      if (APPROVAL_CLASS.test(code.replace(/_/g, " ")))
        problems.push(`${code} reads approval-class`);
      const cls = classOf.get(code);
      if (!cls || !CONFIGURATION_CLASSES.has(cls))
        problems.push(`${code} maps to ${cls ?? "no class"}`);
    }
    const fn = new RegExp(
      `export async function ${check.fn}\\([\\s\\S]*?\\n\\}\\n`
    ).exec(src);
    if (!fn) {
      problems.push(`${check.fn} not found`);
      continue;
    }
    if (
      !new RegExp(`!${check.set}\\.has\\(${check.refusal}\\.code\\)`).test(
        fn[0]
      )
    )
      problems.push(`${check.fn} does not gate on the set`);
    const returns = [...fn[0].matchAll(/return \{([^}]*)\}/g)];
    if (
      returns.length !== 1 ||
      !new RegExp(`reasonCode:\\s*${check.refusal}\\.code\\b`).test(
        returns[0]![1]!
      )
    )
      problems.push(
        `${check.fn} must refuse once, with reasonCode: ${check.refusal}.code`
      );
  }
  // The one filing check's `capability.run` entry refuses ONLY with what a
  // proven filing check returns: each refusing return is one of those calls.
  const entry = /"capability\.run": async \([\s\S]*?\n {2}\},\n/.exec(
    readFileSync(CAN_APPLY, "utf-8")
  );
  if (!entry) problems.push("can-apply.ts: no capability.run entry");
  else {
    const returns = [...entry[0].matchAll(/return ([^;]*);/g)].map((m) =>
      m[1]!.trim()
    );
    const refusing = returns.filter((r) => r !== "null");
    const proven = (r: string) =>
      FILING_CHECKS.some((c) => r.startsWith(`${c.fn}(`));
    if (refusing.length === 0 || !refusing.every(proven))
      problems.push(
        `capability.run entry must refuse only through ${FILING_CHECKS.map((c) => c.fn).join(" or ")} (returns: ${returns.join(" | ")})`
      );
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Every `return <object literal>` in `src` whose literal declares `kind: "deny"`.
 * Brace-matched from the `return {` so a nested object cannot truncate the slice.
 */
function denyReturns(src: string): string[] {
  const out: string[] = [];
  const re = /return\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    const literal = src.slice(m.index, i + 1);
    if (/kind:\s*"deny"/.test(literal)) out.push(literal);
  }
  return out;
}

describe("TRIPWIRE: capability refusals carry an enable-link", () => {
  const executeSrc = readFileSync(EXECUTE, "utf-8");

  it("finds the refusal set by scanning source (extraction is not vacuous)", () => {
    const denies = denyReturns(executeSrc);
    // Floor, not an exact count: a broken brace-matcher or a renamed field must
    // fail here rather than pass a tripwire that checked nothing.
    expect(denies.length).toBeGreaterThanOrEqual(3);
    // Both classes must be non-empty, or the predicate is not actually splitting
    // anything and the next assertion is vacuous.
    expect(denies.filter(isRefusalInScope).length).toBeGreaterThanOrEqual(2);
    expect(
      denies.filter((d) => !isRefusalInScope(d)).length
    ).toBeGreaterThanOrEqual(1);
  });

  it("the recipe-filing exemption is PROVEN, and fires on exactly one deny", () => {
    // Floors: a broken parse must fail here, never exempt silently. The proof
    // reads builtin-verbs.ts; if it fails the deny is back in scope and the
    // next test goes red too, naming the deny.
    const proof = recipeFilingExemption();
    expect(proof.problems).toEqual([]);
    expect(
      denyReturns(executeSrc).filter((d) => isRecipeFilingRefusal(d))
    ).toHaveLength(1);
    // Self-check on a literal sample: the same deny shape is exempted only
    // when its value was bound from `filingRefusalOf`.
    const deny =
      'return {\n  kind: "deny",\n  reason: r.message,\n  reasonCode: r.reasonCode,\n}';
    expect(
      isRecipeFilingRefusal(deny, `const r = filingRefusalOf(err);\n${deny}`)
    ).toBe(true);
    expect(
      isRecipeFilingRefusal(
        deny,
        `const r = filingRefusalOf(err);\nconst r = await somethingElse(p);\n${deny}`
      )
    ).toBe(false);
  });

  it("every approval-class deny carries `enable`", () => {
    const offenders = denyReturns(executeSrc)
      .filter(isRefusalInScope)
      .filter((d) => !/\benable\b/.test(d));
    expect(offenders, WHY_IT_MATTERS).toEqual([]);
  });

  it("the gate-deny wrapper resolves an enable-link before returning", () => {
    // The dominant refusal is not a literal reason in this file — it is the gate's
    // own `decision.decision === "deny"` (its reason lives in @synap/capability-gate,
    // which cannot import this package's deep-links). The wrapper is where the link
    // must be attached, so assert the wrapper, not just the literals.
    const wrapper =
      /decision\.decision === "deny"\)\s*\{([\s\S]*?)\n {2}\}/.exec(executeSrc);
    expect(
      wrapper,
      "gate-deny wrapper not found — did the branch move?"
    ).not.toBeNull();
    expect(wrapper![1], WHY_IT_MATTERS).toMatch(/resolveRefusalBlock/);
    expect(wrapper![1], WHY_IT_MATTERS).toMatch(/reason: "enable"/);
  });

  it("a dead CONNECTION resolves `connect`, never `enable` — the fixes differ", () => {
    const connect = /async function attachConnectBlock\(([\s\S]*?)\n\}/.exec(
      executeSrc
    );
    expect(connect, "attachConnectBlock not found").not.toBeNull();
    expect(connect![1]).toMatch(/no_connection/);
    expect(connect![1]).toMatch(/reason: "connect"/);
  });

  it("DISCOVERY: the sectioned registry attaches a block per row", () => {
    // Moment 1 — an agent must be able to surface this BEFORE trying, off the
    // `granted:false` / `connected:false` it already receives.
    const src = readFileSync(REGISTRY, "utf-8");
    expect(src, WHY_IT_MATTERS).toMatch(/resolveCapabilityBlock\(/);
    expect(src).toMatch(/row\.blocked = blocked/);
  });

  it("both agent-facing doors FORWARD the link (a dropped link is no link)", () => {
    expect(readFileSync(MCP_HANDLER, "utf-8"), WHY_IT_MATTERS).toMatch(
      /outcome\.enable \? \{ enable: outcome\.enable \}/
    );
    expect(readFileSync(HUB_EXECUTE, "utf-8"), WHY_IT_MATTERS).toMatch(
      /outcome\.enable \? \{ enable: outcome\.enable \}/
    );
  });

  it("the link's kind is served by the typed /open route (no costume links)", () => {
    // `openTypedLink` may only emit kinds `TYPED_OPEN_KINDS` actually serves.
    // apps/api/src/open-kinds.lock.test.ts locks the other half of this against
    // pod-admin; this half locks the EMITTER, which lives in this package.
    const deepLinks = readFileSync(
      join(API_SRC, "utils/deep-links.ts"),
      "utf-8"
    );
    const kinds = /TYPED_DEEP_LINK_KINDS = \[([^\]]*)\]/.exec(deepLinks);
    expect(kinds).not.toBeNull();
    expect(kinds![1]).toContain('"capability"');
  });

  it("the link says which client can do the fix: a provider account's connect → web, another credential's → desktop", () => {
    // Connecting a provider (OAuth) account is on the web since lane A3
    // (30 Nov 2026): pod-admin's capability page starts it through
    // `connectors.session`. Until then this said "desktop", and a phone-only
    // human was told to find a computer for a step the pod's own website now
    // does. A credential that is not a provider account (a vault key) is
    // still connected in the app: that page hands it over ("Connect in app").
    const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const connection = {
      required: true,
      kind: "provider",
      provider: "google",
      state: "missing",
    } as const;
    expect(
      capabilityNextAction("needs_connection", "X", connection, id).opensIn
    ).toBe("web");
    expect(
      capabilityNextAction(
        "needs_connection",
        "X",
        {
          ...connection,
          state: "expired",
        },
        id
      ).opensIn
    ).toBe("web");
    expect(
      capabilityNextAction(
        "needs_connection",
        "X",
        { required: true, kind: "vault", state: "missing" },
        id
      ).opensIn
    ).toBe("desktop");
    expect(
      capabilityNextAction("needs_connection", "X", undefined, id).opensIn
    ).toBe("desktop");
    for (const status of ["connected", "draft", "partial"] as const) {
      const action = capabilityNextAction(status, "X", undefined, id);
      expect(action.kind).toBe("enable");
      expect(action.opensIn).toBe("web");
    }
    expect(capabilityNextAction("ready", "X", undefined, id).opensIn).toBe(
      "web"
    );
    // No container, no link — and no claim about where it opens.
    expect(
      capabilityNextAction("draft", "X", undefined, null).opensIn
    ).toBeUndefined();
  });

  it("a `web` claim for CONNECT is backed by the web page's connect door", () => {
    // `opensIn: "web"` on a connect is only true while pod-admin's capability
    // page (where `/open/capability/<id>` lands a human) starts the connect
    // itself. Parsed (pod-admin is not importable here). It does NOT prove the
    // door is drawn for every state: the page's own component test does.
    const page = readFileSync(
      join(
        API_SRC,
        "../../../apps/pod-admin/app/_lib/object/views/capability-object.tsx"
      ),
      "utf-8"
    );
    expect(page, "the capability page uses the connect door").toMatch(
      /\buseProviderConnect\(/
    );
    const door = readFileSync(
      join(
        API_SRC,
        "../../../apps/pod-admin/app/_lib/connect/provider-connect.tsx"
      ),
      "utf-8"
    );
    // The same session door every client starts a connect through.
    expect(door).toMatch(/connectors\.session\.useMutation\(/);
    expect(door).toMatch(/connectors\.disconnect\.useMutation\(/);
  });

  it("a `web` claim is backed by a web host for the capability kind", () => {
    // `opensIn: "web"` is only true while the public route 302s a human to
    // pod-admin's capability page. Parsed (apps/api is not importable here).
    const dispatch = readFileSync(
      join(API_SRC, "../../../apps/api/src/open-dispatch.ts"),
      "utf-8"
    );
    const hosted = /WEB_HOSTED_OPEN_KINDS = \[([^\]]*)\]/.exec(dispatch);
    expect(hosted, "WEB_HOSTED_OPEN_KINDS not found").not.toBeNull();
    expect(hosted![1], WHY_IT_MATTERS).toContain('"capability"');
  });
});

/**
 * TRIPWIRE (second half) — every refusal must also EMIT A HUMAN-FACING RECORD.
 *
 * The enable-link above is handed to the CALLING AGENT. If that agent is a cron,
 * a background flow, or simply one that gives up, the human never learns they
 * were blocked: a capped agent and a dead agent were byte-identical from the UI.
 * A refusal must therefore leave a row the runs feed can render — and the record
 * must reach a READER, which is asserted here too (an emitter with no consumer
 * is the exact shape of defect this work exists to close).
 *
 * Derived, not hand-listed: the deny set comes from the SAME source scan as the
 * enable-link half above (`denyReturns` + `isRefusalInScope`), so a refusal added
 * tomorrow is in scope automatically.
 */
const PERMISSION_CHECK = join(API_SRC, "utils/permission-check.ts");
const RUNS_READER = join(API_SRC, "services/runs/index.ts");

const WHY_EMIT_MATTERS =
  "A refusal that emits nothing is invisible: no event, no notification, no " +
  "proposal. The agent may never relay the enable-link, and the user never " +
  "learns anything was blocked. Emit via `recordRefusedCapabilityRun` " +
  "(execute-capability.ts) so the runs feed renders it as `blocked_by_policy`.";

describe("TRIPWIRE: capability refusals emit a human-facing record", () => {
  const executeSrc = readFileSync(EXECUTE, "utf-8");

  it("every in-scope deny is PAIRED with its own emit (one record per refusal)", () => {
    const denies = denyReturns(executeSrc).filter(isRefusalInScope);
    expect(denies.length).toBeGreaterThanOrEqual(2);
    const offenders: string[] = [];
    for (const literal of denies) {
      const at = executeSrc.indexOf(literal);
      const before = executeSrc.slice(0, at);
      const emitAt = before.lastIndexOf("recordRefusedCapabilityRun({");
      if (emitAt === -1) {
        offenders.push(literal);
        continue;
      }
      // The emit must be THIS refusal's, not the previous one's: no other deny
      // return may sit between the emit and this return. Stripping one emit
      // therefore fails on the deny it belonged to, never silently borrows a
      // sibling's.
      const between = executeSrc.slice(emitAt, at);
      if (/return\s*\{[^}]*kind:\s*"deny"/.test(between))
        offenders.push(literal);
    }
    expect(offenders, WHY_EMIT_MATTERS).toEqual([]);
  });

  it("the three refusal reasons stay DISTINCT (they need different fixes)", () => {
    // not_approved → enable the container. not_connected → fix the account.
    // capped → clear the review queue. Collapsing any two names the wrong fix.
    expect(executeSrc).toMatch(/"not_approved"/);
    expect(executeSrc).toMatch(/"not_connected"/);
    expect(readFileSync(PERMISSION_CHECK, "utf-8")).toMatch(
      /refusalReason: "capped"/
    );
    const emit =
      /async function recordRefusedCapabilityRun\(([\s\S]*?)\n\}\n/.exec(
        executeSrc
      );
    expect(
      emit,
      "recordRefusedCapabilityRun not found — did it move?"
    ).not.toBeNull();
    // Same event grammar as a SUCCESSFUL direct run — no new event type.
    expect(emit![1]).toMatch(/action: "capability_run"/);
    expect(emit![1]).toMatch(/kind: "capability_run"/);
    expect(emit![1]).toMatch(/outcome: "refused"/);
    expect(emit![1]).toMatch(/refusalReason/);
  });

  it("a dead CONNECTION records `not_connected`, never `not_approved`", () => {
    const connect = /async function attachConnectBlock\(([\s\S]*?)\n\}/.exec(
      executeSrc
    );
    expect(connect).not.toBeNull();
    expect(connect![1], WHY_EMIT_MATTERS).toMatch(/recordRefusedCapabilityRun/);
    expect(connect![1]).toMatch(/refusalReason: "not_connected"/);
  });

  it("the PROPOSAL-CAP refusal emits too, and hands back the remedy", () => {
    // This scan was DEAD until 2026-09-20: it hunted `if (alreadyToday >= cap)`,
    // an identifier with zero occurrences since the cap became a count of
    // PENDING proposals rather than a daily tally. A regex that matches nothing
    // passes every assertion after it, so nobody noticed. Anchored on the live
    // condition now, and extended to the half that was missing in production:
    // the refusal must FILE the cap-raise request and put its link in the
    // reason, because the reason is the only channel every door forwards (the
    // narrow doors have no `synap_governance` tool to ask).
    //
    // The refusal lives in ONE helper (`refuseAtAgentPendingCap`) since the
    // graph capture lane is budgeted too: its body is the scanned branch, past
    // the under-cap early return, and both lanes must still return what it
    // refuses with.
    const src = readFileSync(PERMISSION_CHECK, "utf-8");
    const cap =
      /export async function refuseAtAgentPendingCap\([\s\S]*?\): Promise<[^\n]*\{\n([\s\S]*?)\n\}\n/.exec(
        src
      );
    expect(cap, "proposal-cap branch not found — did it move?").not.toBeNull();
    expect(cap![1]).toMatch(/if \(pendingCount < cap\) return null;/);
    expect(src).toMatch(
      /await refuseAtAgentPendingCap\(\{[\s\S]{0,300}?\}\);\s*if \(refusal\) return refusal;/
    );
    expect(
      readFileSync(
        join(API_SRC, "services/capture-agent/submit-capture-graph.ts"),
        "utf-8"
      )
    ).toMatch(/await refuseAtAgentPendingCap\(/);
    expect(cap![1], WHY_EMIT_MATTERS).toMatch(/emitAiDecision\(/);
    expect(cap![1]).toMatch(/outcome: "refused"/);
    expect(cap![1]).toMatch(/denied: true/);
    expect(
      cap![1],
      "the capped agent must be handed a filed raise request, not advice"
    ).toMatch(/requestRaiseProposalCap\(/);
    expect(cap![1], "the review link must ride in the reason").toMatch(
      /openLink\(capRaise\.proposalId\)/
    );
  });

  it("READER PARITY: the runs feed actually surfaces both refusal kinds", () => {
    // An emitter with no consumer is the defect this whole task exists to close
    // (the enable payload shipped with no reader). Assert the read layer branches
    // on the refusal marker for BOTH ledgers, and renders a governance status.
    const reader = readFileSync(RUNS_READER, "utf-8");
    expect(reader, WHY_EMIT_MATTERS).toMatch(/REFUSED_OUTCOME/);
    expect(reader).toMatch(/AGENT_WRITE_EVENT_KIND/);
    // Both mappers must map a refusal to `blocked_by_policy` — a refusal
    // rendered as `completed` is a worse lie than the silence it replaced.
    const blocked = reader.match(/"blocked_by_policy" as const/g) ?? [];
    expect(blocked.length, WHY_EMIT_MATTERS).toBeGreaterThanOrEqual(2);
  });
});
