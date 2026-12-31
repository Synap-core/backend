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

const REMOVAL =
  "A removal: every surface reads the pod's `review.removal`; a shared reading " +
  "comes with the proposed layer on the object (plan 3.6, delete).";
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
const OUTSIDE_PRODUCER =
  "Filed by a service outside this repo (no backend producer); no projection " +
  "to read, so it stays generic until one exists.";

/**
 * Declared types that read generic today, each with why. Only shrinks: a type
 * that gains a reading leaves this list in the same change.
 */
const GENERIC_ON_PURPOSE: Record<string, string> = {
  "agent/connect": CONNECT,
  "agent/held_writes": HELD_WRITES,
  "aiProvider/delete": REMOVAL,
  "apiKey/delete": REMOVAL,
  "app/connect": CONNECT,
  "automation/delete": REMOVAL,
  "capability/capability.enable": TURNS_ON,
  "capability/delete_credential": REMOVAL,
  "document/create": DOCUMENT,
  "document/delete": REMOVAL,
  "document/update": DOCUMENT,
  "entity/delete": REMOVAL,
  "entity/purge": REMOVAL,
  "entity/merge": OWN_CARD,
  "governance/governance.work_guideline": OWN_CARD,
  "link/delete": REMOVAL,
  "playbook/update": OWN_CARD,
  "project/delete": REMOVAL,
  "relation/delete": REMOVAL,
  "role/delete": REMOVAL,
  "skill/delete": REMOVAL,
  "skill/update": RULE_EDIT,
  "surface/create": OWN_CARD,
  "tool/delete": REMOVAL,
  "workspace/delete": REMOVAL,
  "capability.enable": TURNS_ON,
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
 * Lowered to 27 (30 Dec 2026): the shared field reading (`readings/fields.ts`)
 * reads the 127 types that had each surface draw the pod's field diff, and
 * seven more (records created, packs, filings, a capture's receipt, a
 * structure guideline, a tool run with no projected call).
 */
const GENERIC_CEILING = 27;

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
