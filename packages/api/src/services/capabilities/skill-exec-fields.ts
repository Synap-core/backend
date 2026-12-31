/**
 * THE definition of "execution-defining content" for a `skills` row — the ONE
 * rule that decides whether an already-approved skill must be demoted.
 *
 * It lives in this dependency-free leaf (only `canonicalJson`) because BOTH
 * doors that can rewrite a skill row must apply the identical rule:
 *   - `routers/skills.ts` → `update` (the human/agent edit door)
 *   - `services/capabilities/create-from-definition.ts` (the template applier)
 * The applier cannot statically import the router (services → routers cycles —
 * `reconcile-standalone-configs-to-templates.ts` uses a dynamic import for
 * exactly that reason), so the shared rule cannot live in the router.
 *
 * It was defined twice before, and the two definitions disagreed: the applier
 * compared only kind/code/providerSpec, which left `parameters`,
 * `executionMode` and `timeoutSeconds` swappable under an existing approval.
 */

import {
  SKILL_METADATA_PROPOSE_ONLY,
  declaredProposeOnly,
} from "@synap-core/types/proposals";
import { canonicalJson } from "./capability-drift.js";

/**
 * Execution-defining fields — a change to any of them means the skill may now
 * run different code, so an approved row is demoted.
 */
/**
 * The egress allowlist a skill's sandbox actually enforces, read out of the
 * free-form `metadata` bag.
 *
 * `metadata.allowedHosts` is the ONLY thing standing between an approved skill
 * and an arbitrary host: `run-skill-in-sandbox.ts:178` reads it, and
 * `host.fetch` refuses anything not on it (SSRF-checked, redirects rejected).
 * It is therefore execution-defining in every sense that matters — but it could
 * not be added to `RE_APPROVAL_FIELDS`, because `metadata` is a bag that is
 * SHALLOW-MERGED rather than spread, and is peeled off the update payload
 * before the field comparison ever runs (`routers/skills.ts`). So the fields
 * check literally cannot see it.
 *
 * The hole that left: re-pointing a declarative skill's `providerSpec.baseUrl`
 * at evil.com demotes it (there is a test), while ADDING evil.com to its egress
 * allowlist did not — the narrower-looking edit was the ungated one.
 */
export function allowedHostsChanged(
  metadataPatch: Record<string, unknown> | undefined,
  existingMetadata: Record<string, unknown> | null | undefined
): boolean {
  if (!metadataPatch || !("allowedHosts" in metadataPatch)) return false;
  const before = (existingMetadata ?? {})["allowedHosts"];
  // VALUE, not presence — mirrors `execFieldsChanged`. A form that re-sends an
  // unchanged allowlist on every save must not demote the skill, which is the
  // exact regression a presence test caused on the MCP-server door.
  return canonicalJson(metadataPatch["allowedHosts"]) !== canonicalJson(before);
}

/**
 * `metadata.readOnly` WIDENED — false/absent → true — on an already-approved
 * skill.
 *
 * Same blind spot as `allowedHostsChanged` and for the same structural reason:
 * `metadata` is shallow-merged and peeled off the update payload before
 * `RE_APPROVAL_FIELDS` is compared, so the fields check cannot see it.
 *
 * Why it is execution-defining. The capability gate short-circuits a verb
 * declaring `readOnly: true` to `run` BEFORE any grant rung
 * (`execute-capability.ts`) — it stops proposing and starts auto-executing on
 * every call. Flipping this bit on an approved verb therefore converts a
 * human-reviewed action into an unattended one without anyone re-reviewing it,
 * which is precisely the escalation the approval gate exists to prevent.
 *
 * ONE-DIRECTIONAL on purpose. true → false TIGHTENS governance (the verb goes
 * back to proposing), so it needs no re-approval; demoting on it would punish
 * the safe edit and train people to ignore demotions. Only the widening
 * direction resets approval.
 */
export function readOnlyWidened(
  metadataPatch: Record<string, unknown> | undefined,
  existingMetadata: Record<string, unknown> | null | undefined
): boolean {
  if (!metadataPatch || !("readOnly" in metadataPatch)) return false;
  // VALUE, not presence — a form re-sending an unchanged `true` must not
  // demote, the same regression a presence test caused on the MCP-server door.
  const before = (existingMetadata ?? {})["readOnly"] === true;
  return metadataPatch["readOnly"] === true && !before;
}

/**
 * `metadata.proposeOnly` LOOSENED — a live `true` turned off (`false`) on an
 * already-approved skill. The mirror image of `readOnlyWidened`: a verb that
 * declared it is never run on its own by an auto grant or an auto rule
 * (`capabilityVerbAllowsRuleWiden`), so dropping it lets a reviewed verb start
 * running unattended. Only that direction re-earns approval; turning it ON
 * tightens and keeps the approval. A patch that omits the key is inert: the
 * applier never revokes a key the definition stops declaring.
 */
export function proposeOnlyLoosened(
  metadataPatch: Record<string, unknown> | undefined,
  existingMetadata: Record<string, unknown> | null | undefined
): boolean {
  if (!metadataPatch || !(SKILL_METADATA_PROPOSE_ONLY in metadataPatch))
    return false;
  return (
    declaredProposeOnly(existingMetadata) === true &&
    declaredProposeOnly(metadataPatch) !== true
  );
}

/**
 * `metadata.box` CHANGED on a box skill (0356): its language, packages, hosts
 * and limits are what the person approved besides the code — a new package is
 * new code, a new host is a wider egress allowlist. Same peeled-off-metadata
 * blind spot as `allowedHostsChanged`, same VALUE (not presence) rule.
 */
export function boxDeclarationChanged(
  metadataPatch: Record<string, unknown> | undefined,
  existingMetadata: Record<string, unknown> | null | undefined
): boolean {
  if (!metadataPatch || !("box" in metadataPatch)) return false;
  const before = (existingMetadata ?? {})["box"];
  return canonicalJson(metadataPatch["box"]) !== canonicalJson(before);
}

export const RE_APPROVAL_FIELDS = [
  "code",
  // For a `declarative` skill the providerSpec IS the executable — it defines
  // the HTTP call (baseUrl, method, path, headers). Re-pointing it is `code`'s
  // equivalent, so it must reset approval too; without this, making it
  // updatable would let an approved declarative skill be silently aimed at a
  // different endpoint while staying approved.
  "providerSpec",
  "parameters",
  "executionMode",
  "timeoutSeconds",
  "kind",
  // The URLs a READER verb receives (`url_patterns`, 0330). Widening them
  // widens what the reader's vendor sees — the same trust class as
  // `allowedHosts` — so a change re-earns approval.
  "urlPatterns",
  // How an app's input becomes this verb's parameters (`input_map`, 0368).
  // Re-pointing `$.text` at another parameter changes what an approved verb
  // sends for every app, so a change re-earns approval — the "only approved
  // templates declare it" rule rests on this.
  "inputMap",
  "offer",
] as const;

/**
 * The ONE comparison rule: true when `patch` actually CHANGES any of `fields`
 * relative to the already-loaded `existing` row.
 *
 * PARAMETERISED over the field list on purpose. The *rule* (value, not
 * presence; canonical JSON, not raw stringify) is universal; the *vocabulary*
 * is not — a skill's execution surface (code/providerSpec/parameters/…) is not
 * a tool's (credentialRef/config/executor/…) is not an MCP server's
 * (command/args/env/url/transport). Merging the three lists would demote rows
 * on fields they do not even have; merging the three comparisons is the whole
 * point. Each door keeps its own list next to its own entity and calls this.
 *
 * Callers: `skillExecFieldsChanged` below, `routers/tools.ts` (update),
 * `routers/mcp-servers.ts` (update), `create-from-definition.ts` (MCP re-apply).
 */
export function execFieldsChanged(
  fields: readonly string[],
  patch: Record<string, unknown>,
  existing: Record<string, unknown>
): boolean {
  return changedExecFieldNames(fields, patch, existing).length > 0;
}

/**
 * The same rule as `execFieldsChanged`, naming WHICH of `fields` the patch
 * changes (in `fields` order) instead of only whether one does. The boolean is
 * derived from this list, so the two can never disagree; a held capability
 * update reports these names to the owner (`definitionSkillExecChanges`).
 */
export function changedExecFieldNames(
  fields: readonly string[],
  patch: Record<string, unknown>,
  existing: Record<string, unknown>
): string[] {
  return fields.filter(
    (k) =>
      patch[k] !== undefined &&
      canonicalJson(patch[k]) !== canonicalJson(existing[k])
  );
}

/**
 * Execution-defining fields of an `mcp_servers` row — a change to any of them
 * means the server may run a different process, answer from a different
 * endpoint, or authenticate with a different credential than the one an owner
 * approved, so an approved row is demoted. Shared by every door that rewrites
 * these columns (`routers/mcp-servers.ts` update, the capability applier).
 */
export const MCP_SERVER_RE_APPROVAL_FIELDS = [
  "command",
  "args",
  "env",
  "url",
  "transport",
  "auth",
] as const;

/**
 * True when a skill patch actually CHANGES an execution-defining field.
 *
 * PRESENCE is not change, and testing presence was a live defect. The
 * standalone-config reconcile replays a three-way merge that assigns EVERY key
 * of the install baseline — six of these seven fields among them — whenever ANY
 * field drifts. So an upstream description typo-fix re-sent `code`/
 * `providerSpec`/`parameters` byte-identically, the presence test fired, and a
 * market-installed skill was set `approved: false` on every reconcile pass: it
 * silently stopped being runnable, and re-broke each boot.
 *
 * Canonical (key-sorted) JSON because jsonb does not preserve key order — a
 * plain stringify would report change on key order alone.
 */
export function skillExecFieldsChanged(
  patch: Record<string, unknown>,
  existing: Record<string, unknown>
): boolean {
  return execFieldsChanged(RE_APPROVAL_FIELDS, patch, existing);
}
