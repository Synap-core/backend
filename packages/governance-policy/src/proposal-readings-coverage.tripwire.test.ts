/**
 * TRIPWIRE — every declared type of request has ONE reading, or a stated
 * reason it still reads generic (plan 3.1, founder 29 Nov 2026).
 *
 * A request (an agent's change waiting for a person) is read on several
 * surfaces; until this wave each surface derived its own title and body, and
 * a new type silently fell back to a raw field grid. The readings now live
 * once in `@synap-core/types/proposals/readings` (`PROPOSAL_READINGS`); this
 * file holds every declared type to them.
 *
 *   LEFT  = the declared request types, DERIVED, never hand-listed:
 *           `GOVERNED_WRITE_DOORS` (every `${targetType}/${proposalType}` a
 *           proposal can be filed under) ∪ `PROPOSAL_TYPE_ONLY_EXECUTOR_KEYS`.
 *   RIGHT = the reading each resolves to through the SAME resolver the
 *           surfaces call (`readingKindOf`), or an entry in
 *           {@link GENERIC_ON_PURPOSE} saying why it is generic today.
 *
 * A declared type in neither fails (decide its reading, or say why not). An
 * entry here whose type now has a reading fails ("remove the entry"). The
 * generic list only shrinks ({@link GENERIC_CEILING}).
 *
 * Lives here because the package graph allows it only here: this package
 * depends on `@synap-core/types`, never the reverse, so the types package
 * cannot see the door map. The readings are imported from SOURCE, test-only
 * (the `review-package-coverage.tripwire.test.ts` precedent).
 */
import { describe, expect, it } from "vitest";
import {
  GOVERNED_WRITE_DOORS,
  PROPOSAL_TYPE_ONLY_EXECUTOR_KEYS,
} from "./index.js";
import {
  PROPOSAL_READINGS,
  READING_KINDS,
  readingKindOf,
} from "../../types/src/proposals/readings/registry.js";

// ── Why a type reads generic today (one line each, the next wave's map) ──────

const FIELD_DIFF =
  "No shared reading yet: each surface draws the pod's field diff " +
  "(`review.changes`) or its own fallback. Its reading comes with the proposed " +
  "layer on the object (plan 3.6) or when a surface needs more.";
const REMOVAL =
  "A removal: every surface reads the pod's `review.removal`; a shared reading " +
  "comes with the proposed layer on the object (plan 3.6, delete).";
const TOOL_RUN =
  "A `run` filed on a capability carries no projected call (`review.toolRun` " +
  "reads `capability.run` only), so it has no flow to draw; it reads generic " +
  "until a producer files it with one.";
const DOCUMENT =
  "A document create or edit: each surface draws it with its own document " +
  "model (pod admin `document-update-model`, web `DocumentDiffView`, relay " +
  "`DocumentChangeReview`). Shared with the proposed layer (plan 3.6, first).";
const CONNECT =
  "An app's or agent's ask for access: titled and lined by the shared " +
  "`describeAppConnectProposal`, drawn per surface. Its body moves in a later wave.";
const HELD_WRITES =
  "An agent's held writes: read by the shared `deriveDeferredWritesReview` " +
  "(pod admin) and its hooks copy (web, relay). Wave 3 deletes the copy.";
const TURNS_ON =
  "Turning a capability on: every surface reads the pod's `review.turnsOn`. " +
  "A shared reading comes in a later wave.";
const RULE_EDIT =
  "A rule or skill edit: generic on every surface today. Its reading is a " +
  "text diff of the body (wave 4).";
const OWN_CARD =
  "A surface already draws it with a card of its own (web, relay or pod " +
  "admin), not shared yet: it moves into a shared reading in wave 4.";
const CAPTURE_RECEIPT =
  "The receipt of a capture that applied at once (never pending): drawn as " +
  "its graph. The capture reading is for the request that waits.";
const OUTSIDE_PRODUCER =
  "Filed by a service outside this repo (no backend producer); no projection " +
  "to read, so it stays generic until one exists.";

/**
 * Declared types that read generic today, each with why. Only shrinks: a type
 * that gains a reading leaves this list in the same change.
 */
const GENERIC_ON_PURPOSE: Record<string, string> = {
  "a2ai/join": FIELD_DIFF,
  "agent/connect": CONNECT,
  "agent/held_writes": HELD_WRITES,
  "agent/updateCapabilities": FIELD_DIFF,
  "agentTemplate/update": FIELD_DIFF,
  "aiProvider/create": FIELD_DIFF,
  "aiProvider/delete": REMOVAL,
  "aiProvider/update": FIELD_DIFF,
  "apiKey/create": FIELD_DIFF,
  "apiKey/delete": REMOVAL,
  "apiKey/update": FIELD_DIFF,
  "app/connect": CONNECT,
  "artifact/create": FIELD_DIFF,
  "artifact/setState": FIELD_DIFF,
  "automation/activate": FIELD_DIFF,
  "automation/archive": FIELD_DIFF,
  "automation/create": FIELD_DIFF,
  "automation/delete": REMOVAL,
  "automation/execute": FIELD_DIFF,
  "automation/update": FIELD_DIFF,
  "bento/arrange": FIELD_DIFF,
  "capability/attach": FIELD_DIFF,
  "capability/capability.enable": TURNS_ON,
  "capability/capability.install": FIELD_DIFF,
  "capability/capability.update": FIELD_DIFF,
  "capability/create": FIELD_DIFF,
  "capability/delete_credential": REMOVAL,
  "capability/renderer.set": FIELD_DIFF,
  "capability/run": TOOL_RUN,
  "cell/create": FIELD_DIFF,
  "cell/define": FIELD_DIFF,
  "cell/install": FIELD_DIFF,
  "cell/retire": FIELD_DIFF,
  "cell/update": FIELD_DIFF,
  "channel/bind": FIELD_DIFF,
  "channel/create_branch": FIELD_DIFF,
  "channel/create_external": FIELD_DIFF,
  "channel/delete_external": FIELD_DIFF,
  "channel/merge_branch": FIELD_DIFF,
  "channel/unbind": FIELD_DIFF,
  "command/execute": FIELD_DIFF,
  "context/link": FIELD_DIFF,
  "document/create": DOCUMENT,
  "document/delete": REMOVAL,
  "document/refresher_section_update": FIELD_DIFF,
  "document/section_update": FIELD_DIFF,
  "document/session_narrative_update": FIELD_DIFF,
  "document/update": DOCUMENT,
  "document/user_edit": FIELD_DIFF,
  "entity/capture.graph": CAPTURE_RECEIPT,
  "entity/create": OWN_CARD,
  "entity/delete": REMOVAL,
  "entity/purge": REMOVAL,
  "entity/merge": OWN_CARD,
  "entity/renderer.set": FIELD_DIFF,
  "entity/restore": FIELD_DIFF,
  "entity/update": FIELD_DIFF,
  "entity/update_pack": OWN_CARD,
  "facet/attach": FIELD_DIFF,
  "facet/detach": FIELD_DIFF,
  "facet/update": FIELD_DIFF,
  "focus_session/create": FIELD_DIFF,
  "focus_session/dev.plan_approval": FIELD_DIFF,
  "focus_session/grant_capability": FIELD_DIFF,
  "focus_session/orchestrate": FIELD_DIFF,
  "focus_session/playbook.stage_gate": FIELD_DIFF,
  "governance/automation.health_advisory": FIELD_DIFF,
  "governance/governance.advisory": FIELD_DIFF,
  "governance/governance.raise_ceiling": FIELD_DIFF,
  "governance/governance.structure_guideline": OWN_CARD,
  "governance/governance.tighten_lane": FIELD_DIFF,
  "governance/governance.tighten_posture": FIELD_DIFF,
  "governance/governance.widen_lane": FIELD_DIFF,
  "governance/governance.work_guideline": OWN_CARD,
  "installation/request": FIELD_DIFF,
  "observation/observation.accept": FIELD_DIFF,
  "library/organize": FIELD_DIFF,
  "link/create": FIELD_DIFF,
  "link/delete": REMOVAL,
  "messaging/delete_account": FIELD_DIFF,
  "messaging/import_history": FIELD_DIFF,
  "playbook/archive": FIELD_DIFF,
  "playbook/create": FIELD_DIFF,
  "playbook/promote": FIELD_DIFF,
  "playbook/run": FIELD_DIFF,
  "playbook/set_run_choice": FIELD_DIFF,
  "playbook/update": OWN_CARD,
  "playbook_run/update": FIELD_DIFF,
  "pod_hygiene/cleanup_pack": OWN_CARD,
  "proactive/recap": FIELD_DIFF,
  "profile/change_scope": FIELD_DIFF,
  "profile/create": FIELD_DIFF,
  "profile/declare_lifecycle": FIELD_DIFF,
  "profile/grant_access": FIELD_DIFF,
  "profile/merge": FIELD_DIFF,
  "profile/renderer.set": FIELD_DIFF,
  "profile/retire": FIELD_DIFF,
  "project/archive": FIELD_DIFF,
  "project/create": FIELD_DIFF,
  "project/delete": REMOVAL,
  "project/file_entities": OWN_CARD,
  "project/instantiate_from_playbook": FIELD_DIFF,
  "project/spawn_from_session": FIELD_DIFF,
  "project/update": FIELD_DIFF,
  "projectMember/create": FIELD_DIFF,
  "property_def/change_lifecycle_options": FIELD_DIFF,
  "property_def/create": FIELD_DIFF,
  "property_def/retire": FIELD_DIFF,
  "property_def/update": FIELD_DIFF,
  "relation/create": FIELD_DIFF,
  "relation/delete": REMOVAL,
  "relation/expose": FIELD_DIFF,
  "relation/update": FIELD_DIFF,
  "relation_def/create": FIELD_DIFF,
  "role/create": FIELD_DIFF,
  "role/delete": REMOVAL,
  "role/update": FIELD_DIFF,
  "rule/create": FIELD_DIFF,
  "rule/update": FIELD_DIFF,
  "settings/settings.update": FIELD_DIFF,
  "share/create": FIELD_DIFF,
  "skill/create": FIELD_DIFF,
  "skill/delete": REMOVAL,
  "skill/update": RULE_EDIT,
  "surface/attach": FIELD_DIFF,
  "surface/create": OWN_CARD,
  "surface/detach": FIELD_DIFF,
  "tool/create": FIELD_DIFF,
  "tool/delete": REMOVAL,
  "tool/provisionWebhook": FIELD_DIFF,
  "tool/setAuthBinding": FIELD_DIFF,
  "tool/update": FIELD_DIFF,
  "track/assign_agent": FIELD_DIFF,
  "track/create": FIELD_DIFF,
  "track/playbook.stage_gate": FIELD_DIFF,
  "track/update": FIELD_DIFF,
  "trusted_issuer/trusted_issuer.widen_scopes": FIELD_DIFF,
  "vault/grant": FIELD_DIFF,
  "vault/vault.request": FIELD_DIFF,
  "view/create": FIELD_DIFF,
  "view/update": FIELD_DIFF,
  "view/updateContent": FIELD_DIFF,
  "whiteboard/delete_shapes": FIELD_DIFF,
  "whiteboard/place": FIELD_DIFF,
  "whiteboard/update_shapes": FIELD_DIFF,
  "widget/register": FIELD_DIFF,
  "workspace/adopt": FIELD_DIFF,
  "workspace/archive": FIELD_DIFF,
  "workspace/bind_need": FIELD_DIFF,
  "workspace/configure_public_projection": FIELD_DIFF,
  "workspace/create": FIELD_DIFF,
  "workspace/declare_source": FIELD_DIFF,
  "workspace/delete": REMOVAL,
  "workspace/restore": FIELD_DIFF,
  "workspace/update": FIELD_DIFF,
  "workspaceMember/add": FIELD_DIFF,
  "workspaceMember/remove": FIELD_DIFF,
  "workspaceMember/updateRole": FIELD_DIFF,
  "capability.enable": TURNS_ON,
  "capability.install": FIELD_DIFF,
  "provider.action": OUTSIDE_PRODUCER,
};

/**
 * The ratchet: the size of the list above. It may only ever be LOWERED.
 * One exception, named: 159 (was 158) for `entity/purge`, a NEW door
 * (founder decision 3, 19 Dec 2026: an AI may ask to delete for good). It is a
 * removal, read exactly like its sibling `entity/delete` (`review.removal`),
 * which is generic for the same reason; no reading kind fits a removal yet.
 * Lower it back when removals get their shared reading (plan 3.6, delete).
 * A second, named exception: 160 (was 159) for `observation/observation.accept`
 * ("an unverified source says X: accept it?"), founder-approved on 21 Dec 2026
 * (decision recorded in the slice 2 session d819687b). Its own display reading
 * comes later in the UI lane, which then lowers the cap.
 * A third: 161 (was 160) for `document/delete`, the governed document delete
 * (founder decisions D1-D9, 20 Dec 2026), a removal read like `entity/delete`,
 * generic for the same reason.
 * A fourth: 162 (was 161) for `capability/delete_credential`, an agent's ask to
 * remove a credential (`DELETE /capabilities/:id/credentials/:id`), a removal
 * read like `tool/delete` and `apiKey/delete` (`review.removal`), generic for
 * the same reason: no reading kind fits a removal yet. Founder-approved on
 * 24 Dec 2026 (security review of e2095ff57d, finding H; slice session
 * b5c4c774). Lower it back with the others when removals get their reading.
 * Lowered to 161 (29 Dec 2026): `knowledgeKey/create` reads as a knowledge
 * key (`knowledge-key.ts`), with the update and archive doors that came with it.
 */
const GENERIC_CEILING = 161;

const LEFT: string[] = [
  ...Object.keys(GOVERNED_WRITE_DOORS),
  ...PROPOSAL_TYPE_ONLY_EXECUTOR_KEYS,
].sort();

/** The reading a declared key resolves to, through the surfaces' own resolver. */
function readingOf(key: string) {
  const slash = key.indexOf("/");
  return slash < 0
    ? readingKindOf({ proposalType: key })
    : readingKindOf({
        targetType: key.slice(0, slash),
        proposalType: key.slice(slash + 1),
      });
}

describe("every declared request type has a reading, or says why not", () => {
  it("the scanned set is the declared vocabulary, and it is not small", () => {
    expect(LEFT.length).toBeGreaterThan(150);
    expect(new Set(LEFT).size).toBe(LEFT.length);
  });

  it("SELF-GUARD: a known reading resolves (entity/transition → statusMove)", () => {
    expect(readingOf("entity/transition")).toBe("statusMove");
    expect(readingOf("nonexistent-target/nonexistent-action")).toBeNull();
  });

  it("every declared type resolves to a reading or to GENERIC_ON_PURPOSE", () => {
    const unread = LEFT.filter(
      (key) =>
        readingOf(key) === null && !Object.hasOwn(GENERIC_ON_PURPOSE, key)
    );
    expect(
      unread,
      `These request types have no reading and no reason to be generic. ` +
        `Register a reading in \`PROPOSAL_READINGS\` ` +
        `(packages/types/src/proposals/readings/registry.ts), or add a ` +
        `GENERIC_ON_PURPOSE entry saying why it reads generic:\n  ` +
        unread.join("\n  ")
    ).toEqual([]);
  });

  it("no GENERIC_ON_PURPOSE entry has a reading (remove the entry)", () => {
    const stale = Object.keys(GENERIC_ON_PURPOSE).filter(
      (key) => readingOf(key) !== null
    );
    expect(
      stale,
      `These types now have a reading: delete their GENERIC_ON_PURPOSE ` +
        `entries and lower GENERIC_CEILING:\n  ${stale.join("\n  ")}`
    ).toEqual([]);
  });

  it("every GENERIC_ON_PURPOSE entry names a declared type, with a reason", () => {
    const declared = new Set(LEFT);
    const dead = Object.keys(GENERIC_ON_PURPOSE).filter(
      (key) => !declared.has(key)
    );
    expect(dead, "Not a declared request type (renamed or removed)").toEqual(
      []
    );
    const reasonless = Object.entries(GENERIC_ON_PURPOSE)
      .filter(([, reason]) => reason.trim().length < 40)
      .map(([key]) => key);
    expect(reasonless).toEqual([]);
  });

  it("every registered reading reads a declared type, and every kind is used", () => {
    const declared = new Set(LEFT);
    expect(
      Object.keys(PROPOSAL_READINGS).filter((key) => !declared.has(key))
    ).toEqual([]);
    const used = new Set(Object.values(PROPOSAL_READINGS));
    expect(READING_KINDS.filter((kind) => !used.has(kind))).toEqual([]);
  });

  it("the generic list never grows", () => {
    expect(
      Object.keys(GENERIC_ON_PURPOSE).length,
      `GENERIC_ON_PURPOSE grew past ${GENERIC_CEILING}: a new type was ` +
        `parked as generic instead of read. Give it a reading; do not raise ` +
        `the ceiling.`
    ).toBeLessThanOrEqual(GENERIC_CEILING);
  });
});
