/**
 * TRIPWIRE — a client may DECLARE a deliverable; only the server may STAMP one.
 *
 * THE BUG THIS EXISTS FOR. `completeOutput` refuses to close a slot the agent
 * itself declared `owner: 'human'`. The WHOLESALE `expectedOutputs` path had no
 * such floor: one `synap_update_session` call carrying
 * `[{kind, label, status: "done"}]` stamped the same slot done with no receipt,
 * and `mergeExpectedOutputs`' rule — "an explicit value wins" — was what let it
 * through. The same hole forged `attestedBy` naming the user, and hid an owed
 * slot behind a `retiredAt`. The `expected-output-done-one-door` tripwire is a
 * proximity scan over the `completeOutput` literal and cannot see this path at
 * all, which is why the hole survived it.
 *
 * WHAT MAKES THIS A GUARD AND NOT A TEST.
 *   - The field set is DERIVED from `expectedOutputWireSchema.shape` — the same
 *     runtime value the type system holds in lock-step with `ExpectedOutput`
 *     (`satisfies z.ZodType<ExpectedOutput, ExpectedOutput>`). A new field joins
 *     this scan BY EXISTING; there is no list here to forget to update.
 *   - Every assertion is BEHAVIOURAL: the field is pushed through the real merge
 *     and the outcome is read off the result. Nothing asserts that a name
 *     appears in a list.
 *   - The non-vacuity floors below fail if the derivation ever yields an empty
 *     or implausibly small set — the failure mode where a scan quietly stops
 *     looking and every assertion after it passes.
 *
 * WHAT IT DOES NOT COVER, measured. It exercises `mergeExpectedOutputs`, which
 * is the one function all four wholesale doors call (tRPC ×2, Hub REST, the
 * approval executor) — verified by grepping the call sites, not assumed. It does
 * NOT prove each door reaches the merge; a door that stopped calling it would
 * pass this file. The CREATE path (`createFocusSession`) is out of its scope
 * entirely: a session may still be created with a slot already stamped, which is
 * a separate, un-closed hole.
 */
import { describe, it, expect } from "vitest";
import {
  expectedOutputWireSchema,
  mergeExpectedOutputs,
  detectServerStampedWrites,
  CLIENT_DECLARABLE_OUTPUT_FIELDS,
  SERVER_STAMPED_OUTPUT_FIELDS,
} from "../services/focus-sessions/update-session.js";
import type { ExpectedOutput } from "@synap/playbooks";

/** Every field the WIRE knows about — derived, never hand-listed. */
const WIRE_FIELDS = Object.keys(expectedOutputWireSchema.shape) as Array<
  keyof ExpectedOutput
>;

/**
 * A STORED value and a DIFFERENT incoming one per server-stamped field. The
 * pair is the point: equal means round-trip (allowed), different means the
 * caller is authoring a receipt (refused). Typed against `ExpectedOutput`, so a
 * new field with an incompatible sample is a compile error and a MISSING one is
 * caught by the completeness floor below rather than silently skipped.
 */
const STORED: Required<
  Pick<ExpectedOutput, (typeof SERVER_STAMPED_OUTPUT_FIELDS)[number]>
> = {
  key: "stored-slot",
  anchor: {
    kind: "document",
    documentId: "44444444-4444-4444-8444-444444444444",
  },
  handedBackAt: "2026-09-01T12:00:00.000Z",
  satisfiedByEvidence: {
    kind: "output",
    id: "document:stored",
    at: "2026-09-01T12:30:00.000Z",
  },
  status: "pending",
  criterionKey: "no-stale",
  outputKey: "landing-copy",
  paramName: "channel",
  claimedDone: false,
  satisfiedByProposalId: "11111111-1111-1111-1111-111111111111",
  delegatedTo: "researcher",
  delegatedAt: "2026-09-01T10:00:00.000Z",
  returnedReason: "Missing the numbers",
  returnedAt: "2026-09-01T11:00:00.000Z",
  owedSince: "2026-09-01T09:00:00.000Z",
  askedBy: "44444444-4444-4444-4444-444444444444",
  askCause: { kind: "run", ref: { kind: "session", id: "run-1" } },
  attestedBy: "22222222-2222-2222-2222-222222222222",
  attestedAt: "2026-09-01T12:00:00.000Z",
  retiredAt: "2026-09-01T13:00:00.000Z",
  retiredReason: "session_cancelled",
  askVersion: 7,
  keptOwedAt: "2026-09-01T13:30:00.000Z",
  laterUntil: "2026-09-01T14:30:00.000Z",
  answerPickedUpAt: "2026-09-01T15:00:00.000Z",
  answerHistory: [
    {
      text: "Earlier: the US account",
      messageId: null,
      answeredBy: "22222222-2222-2222-2222-222222222222",
      answeredAt: "2026-08-01T14:00:00.000Z",
    },
  ],
  decisionId: "66666666-6666-6666-6666-666666666666",
  subjectEdge: {
    status: "linked",
    relationType: "made_for",
    relationId: "88888888-8888-8888-8888-888888888888",
    at: "2026-09-01T16:00:00.000Z",
  },
  answer: {
    text: "Use the EU account",
    messageId: "55555555-5555-5555-5555-555555555555",
    answeredBy: "22222222-2222-2222-2222-222222222222",
    answeredAt: "2026-09-01T14:00:00.000Z",
    value: { type: "chip", chip: { label: "EU account", value: "eu" } },
    via: "relayed",
    relayedBy: "44444444-4444-4444-4444-444444444444",
    relaySurface: "claude-code",
    quote: "use the EU one",
  },
  pendingRelay: {
    text: "Yes",
    value: { type: "confirm", confirmed: true },
    relayedBy: "44444444-4444-4444-4444-444444444444",
    quote: "yes ship it",
    relayedAt: "2026-09-01T14:30:00.000Z",
  },
  resolvesWhen: { moves: "pr:synap-core/backend#1694" },
  lapsesAt: "2026-09-15T09:00:00.000Z",
  onLapse: "drop",
  resolvedBy: {
    ref: "pr:synap-core/backend#1694",
    eventId: "77777777-7777-7777-7777-777777777777",
    at: "2026-09-02T09:00:00.000Z",
  },
  mergedInto: {
    sessionId: "88888888-8888-4888-8888-888888888888",
    key: "stripe-account",
  },
  parkedAt: "2026-09-02T09:00:00.000Z",
  foldedInto: { key: "head", at: "2026-09-02T09:00:00.000Z" },
};

/** The forgery an agent would attempt for each — every one a real attack. */
const FORGED: typeof STORED = {
  // An agent re-pointing every claim that names this slot by key.
  key: "forged-slot",
  // An agent pinning its question to a document it chose…
  anchor: {
    kind: "document",
    documentId: "99999999-9999-4999-9999-999999999999",
  },
  // …or closing the person's card as handed back by them.
  handedBackAt: "2026-09-08T12:00:00.000Z",
  // An agent closing its own claim with evidence nobody checked.
  satisfiedByEvidence: {
    kind: "ref",
    id: "https://example.com/forged",
    at: "2026-09-08T12:30:00.000Z",
  },
  status: "done",
  criterionKey: "forged-key",
  // An agent holding the person's grade back until an output it chose.
  outputKey: "forged-output",
  // An agent pointing the person's answer at a param it chose.
  paramName: "budget",
  claimedDone: true,
  satisfiedByProposalId: "99999999-9999-9999-9999-999999999999",
  delegatedTo: "someone-else",
  delegatedAt: "2026-09-08T10:00:00.000Z",
  returnedReason: "actually fine",
  returnedAt: "2026-09-08T11:00:00.000Z",
  owedSince: "2026-09-08T09:00:00.000Z",
  // An agent putting its question in another agent's mouth…
  askedBy: "99999999-9999-9999-9999-999999999999",
  // …or dressing its own as the person's decision note.
  askCause: { kind: "decision", ref: { kind: "entity", id: "forged" } },
  attestedBy: "antoine",
  attestedAt: "2026-09-08T12:00:00.000Z",
  retiredAt: "2026-09-08T13:00:00.000Z",
  retiredReason: "session_cancelled",
  askVersion: 1,
  keptOwedAt: "2026-09-08T13:30:00.000Z",
  laterUntil: "2026-09-08T14:30:00.000Z",
  // An agent telling the person it read an answer it never read.
  answerPickedUpAt: "2026-09-08T15:00:00.000Z",
  // An agent rewriting what the person said before.
  answerHistory: [],
  // An agent pointing the person's next answer at a decision it chose.
  decisionId: "77777777-7777-7777-7777-777777777777",
  // An agent claiming an output → subject edge nobody wrote.
  subjectEdge: {
    status: "linked",
    relationType: "made_for",
    relationId: "99999999-9999-9999-9999-999999999999",
    at: "2026-09-08T16:00:00.000Z",
  },
  // An agent putting words in the person's mouth — and handing itself the slot.
  answer: {
    text: "Sure, ship it",
    messageId: null,
    answeredBy: "antoine",
    answeredAt: "2026-09-08T14:00:00.000Z",
    // …and forging WHICH option the person picked, typed.
    value: { type: "confirm", confirmed: true },
  },
  // An agent pre-filling the person's one-tap confirm with words they never said.
  pendingRelay: {
    text: "Yes, deploy",
    value: { type: "confirm", confirmed: true },
    relayedBy: "44444444-4444-4444-4444-444444444444",
    relayedAt: "2026-09-08T14:30:00.000Z",
  },
  // …closing it on an event of its choosing…
  resolvesWhen: { moves: "date:2026-09-02" },
  // …keeping it alive past its lapse, or taking the answer it recommended…
  lapsesAt: "2099-01-01T00:00:00.000Z",
  onLapse: "recommended",
  // …or retiring it as resolved or merged with nothing behind it.
  resolvedBy: {
    ref: "date:2026-09-02",
    eventId: "forged-event",
    at: "2026-09-08T09:00:00.000Z",
  },
  mergedInto: {
    sessionId: "99999999-9999-4999-8999-999999999999",
    key: "forged-question",
  },
  // …or filing it parked, with no card the person ever sees.
  parkedAt: "2026-09-09T09:00:00.000Z",
  foldedInto: { key: "forged-head", at: "2026-09-09T09:00:00.000Z" },
};

const LABEL = "Launch brief";
const storedSlot = (): ExpectedOutput => ({
  kind: "doc",
  label: LABEL,
  owner: "human",
  blockedReason: "credential",
  why: "The Stripe restricted key",
  ...STORED,
});

describe("tripwire: expected-output write authority", () => {
  // ── non-vacuity ───────────────────────────────────────────────────────────
  it("the derivation still sees the fields it hunts", () => {
    // A scan over an empty set passes every assertion after it. These numbers
    // are floors, not exact counts: a NEW field must not fail this test, it
    // must fail the classification test below.
    expect(WIRE_FIELDS.length).toBeGreaterThanOrEqual(15);
    expect(SERVER_STAMPED_OUTPUT_FIELDS.length).toBeGreaterThanOrEqual(12);
    // The sample of what it hunts: the field the bypass actually forged.
    expect(SERVER_STAMPED_OUTPUT_FIELDS).toContain("status");
    expect(SERVER_STAMPED_OUTPUT_FIELDS).toContain("attestedBy");
    expect(SERVER_STAMPED_OUTPUT_FIELDS).toContain("retiredAt");
  });

  it("classifies every wire field exactly once", () => {
    const declarable = new Set<string>(CLIENT_DECLARABLE_OUTPUT_FIELDS);
    const stamped = new Set<string>(SERVER_STAMPED_OUTPUT_FIELDS);
    const unclassified = WIRE_FIELDS.filter(
      (f) => !declarable.has(f) && !stamped.has(f)
    );
    const both = WIRE_FIELDS.filter((f) => declarable.has(f) && stamped.has(f));
    expect(unclassified).toEqual([]);
    expect(both).toEqual([]);
  });

  it("has a stored AND a forged sample for every server-stamped field", () => {
    const missing = SERVER_STAMPED_OUTPUT_FIELDS.filter(
      (f) => STORED[f] === undefined || FORGED[f] === undefined
    );
    expect(missing).toEqual([]);
  });

  // ── the floor itself ──────────────────────────────────────────────────────
  it("REFUSES every server-stamped field a patch tries to STAMP", () => {
    // Stored slot MINUS the field: the caller is minting a receipt that does not
    // exist. Uniform across all twelve, and the shape of the real attacks — a
    // `status: "done"` on an undelivered slot, an `attestedBy` naming the user.
    for (const field of SERVER_STAMPED_OUTPUT_FIELDS) {
      const stored = storedSlot();
      delete stored[field];
      // A patch naming its OWN key over a WITHDRAWN slot of the same label is a
      // new slot, not a stamp on the withdrawn record (`storedTwins`, finding
      // 45163b76): the key forgery is judged against a slot still in play, the
      // withdrawn case has its own test below.
      if (field === "key") {
        delete stored.retiredAt;
        delete stored.retiredReason;
      }
      const patch = {
        kind: "doc",
        label: LABEL,
        [field]: FORGED[field],
      } as ExpectedOutput;
      expect(
        () => mergeExpectedOutputs([stored], [patch]),
        `${field} was stampable by a client patch`
      ).toThrow(/server-stamped/i);
    }
  });

  it("a key proposed over a WITHDRAWN slot of the same label is a new slot, never a stamp on the record", () => {
    const stored = storedSlot();
    delete stored.key;
    const merged = mergeExpectedOutputs(
      [stored],
      [{ kind: "doc", label: LABEL, key: "fresh-key" } as ExpectedOutput]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.key).toBe("fresh-key");
    // Nothing of the withdrawn record rides onto the new slot.
    expect(merged[0]!.retiredAt).toBeUndefined();
    expect(merged[0]!.status ?? "pending").toBe("pending");
  });

  it("REFUSES every server-stamped field a patch tries to OVERWRITE", () => {
    // The other half: a receipt that EXISTS and is being changed to something
    // else. Only fields with two distinct legal values can express this —
    // `retiredReason`'s enum has exactly one member, so for it the stamp case
    // above is the whole of the coverage, which is stated rather than implied.
    const overwritable = SERVER_STAMPED_OUTPUT_FIELDS.filter(
      (f) => STORED[f] !== FORGED[f]
    );
    expect(overwritable.length).toBeGreaterThanOrEqual(
      SERVER_STAMPED_OUTPUT_FIELDS.length - 1
    );
    expect(overwritable).not.toContain("retiredReason");
    for (const field of overwritable) {
      const patch = {
        kind: "doc",
        label: LABEL,
        [field]: FORGED[field],
      } as ExpectedOutput;
      // As in the stamp case: a key is forged over a slot still in play.
      const stored = storedSlot();
      if (field === "key") {
        delete stored.retiredAt;
        delete stored.retiredReason;
      }
      expect(
        () => mergeExpectedOutputs([stored], [patch]),
        `${field} was overwritable by a client patch`
      ).toThrow(/server-stamped/i);
    }
  });

  it("an agent cannot relabel WHERE a stored answer came from", () => {
    // Provenance rides inside `answer`, so the deep compare is its floor: a
    // relayed answer re-sent as a tap is a forged receipt like any other.
    const stored = storedSlot();
    const patch = {
      kind: "doc",
      label: LABEL,
      answer: {
        ...STORED.answer,
        via: "tap",
        confirmedAt: "2026-09-08T00:00:00.000Z",
      },
    } as ExpectedOutput;
    expect(() => mergeExpectedOutputs([stored], [patch])).toThrow(
      /"Launch brief"\.answer/
    );
  });

  it("an honest echo of every stamped field survives the WIRE parse unchanged", () => {
    // A nested key the wire schema does not declare is STRIPPED at the parse;
    // the stripped echo then differs from the stored stamp and a client that
    // merely round-tripped what it read is refused as a forger. Every sample
    // above (answer provenance, pendingRelay included) must parse to itself.
    const echoed = expectedOutputWireSchema.parse(
      JSON.parse(JSON.stringify(storedSlot()))
    );
    expect(echoed).toEqual(storedSlot());
    expect(() =>
      mergeExpectedOutputs([storedSlot()], [echoed as ExpectedOutput])
    ).not.toThrow();
  });

  it("the refusal NAMES the slot and the field — a silent no-op is the defect", () => {
    expect(() =>
      mergeExpectedOutputs(
        [storedSlot()],
        [{ kind: "doc", label: LABEL, status: "done" }]
      )
    ).toThrow(/"Launch brief"\.status/);
  });

  it("the exact bypass from the review: one call, no receipt, slot done", () => {
    // `expectedOutputs: [{kind, label, status: "done"}]` on a human-owned,
    // blocked slot — the wholesale twin of the `completeOutput` the governance
    // floor already refuses.
    expect(() =>
      mergeExpectedOutputs(
        [
          {
            kind: "doc",
            label: LABEL,
            owner: "human",
            blockedReason: "credential",
            why: "The Stripe restricted key",
            owedSince: "2026-09-01T09:00:00.000Z",
          },
        ],
        [{ kind: "doc", label: LABEL, status: "done" }]
      )
    ).toThrow(/Nothing was changed/);
  });

  it("ALLOWS a round-trip: the same stored values, sent straight back", () => {
    // The shape the browser board and `useDeclareOutput` actually produce. This
    // must never error, or the fix breaks every honest client.
    const slot = storedSlot();
    const [merged] = mergeExpectedOutputs([slot], [{ ...slot }]);
    // The stored slot carries its key, so NOTHING moves — not even the key.
    expect(merged).toEqual(slot);
    // A LEGACY slot (no stored key) is keyed — at the key a reader already
    // derived — on its first write (A2). Nothing else moves.
    const { key: _none, ...legacy } = slot;
    const [keyed] = mergeExpectedOutputs([legacy], [{ ...legacy }]);
    expect(keyed).toEqual({ ...legacy, key: "launch-brief" });
  });

  it("ALLOWS a round-trip that went through JSON (an agent's echo)", () => {
    // The echo an agent actually sends: it READ the slot over MCP/REST and sent
    // it back, so every object-valued stamp (`answer`) arrives as a NEW object
    // with equal content. A reference comparison refuses that as a forgery.
    const slot = storedSlot();
    const echoed = JSON.parse(JSON.stringify(slot)) as ExpectedOutput;
    expect(detectServerStampedWrites([slot], [echoed])).toEqual([]);
    const [merged] = mergeExpectedOutputs([slot], [echoed]);
    expect(merged).toEqual(slot);
  });

  it("a patch naming a slot by KEY renames it and keeps its receipts (key-first merge)", () => {
    const slot = storedSlot();
    const [merged] = mergeExpectedOutputs(
      [slot],
      [{ kind: "doc", label: "A brand-new label", key: slot.key }]
    );
    // Matched by key, not by the (changed) label: the receipts ride along.
    expect(merged).toMatchObject({
      label: "A brand-new label",
      key: slot.key,
      attestedBy: slot.attestedBy,
      satisfiedByProposalId: slot.satisfiedByProposalId,
    });
    // Without the key the same rename is a NEW slot — no receipts (label rule).
    const [fresh] = mergeExpectedOutputs(
      [slot],
      [{ kind: "doc", label: "A brand-new label" }]
    );
    expect(fresh).not.toHaveProperty("attestedBy");
  });

  it("carries every stamp forward when the patch is SILENT about it", () => {
    // The erasure guarantee the merge already made must survive the new floor.
    const [merged] = mergeExpectedOutputs(
      [storedSlot()],
      [{ kind: "doc", label: LABEL }]
    );
    for (const field of SERVER_STAMPED_OUTPUT_FIELDS) {
      expect(merged[field], `${field} was erased by a silent patch`).toEqual(
        STORED[field]
      );
    }
  });

  it("DROPS a stamp on a slot with no stored twin, instead of refusing", () => {
    // A new label carries no receipts by definition — nothing is being
    // contradicted, so there is nothing to refuse, and refusing would break the
    // legitimate rename (read the array, change one label, send it back).
    const [merged] = mergeExpectedOutputs(
      [],
      [
        {
          kind: "doc",
          label: "Brand new",
          status: "done",
          attestedBy: "antoine",
          satisfiedByProposalId: "33333333-3333-3333-3333-333333333333",
        },
      ]
    );
    expect(merged.status).toBeUndefined();
    expect(merged.attestedBy).toBeUndefined();
    expect(merged.satisfiedByProposalId).toBeUndefined();
    // …and it still lands as a real, declared slot.
    expect(merged.label).toBe("Brand new");
  });

  it("still lets a client DECLARE the fields it owns", () => {
    // The other half of the split: `owner`/`blockedReason`/`why` are the agent's
    // own declaration and must keep working, including handing a slot BACK.
    const [merged] = mergeExpectedOutputs(
      [{ kind: "doc", label: LABEL, owner: "human", blockedReason: "policy" }],
      [
        {
          kind: "doc",
          label: LABEL,
          icon: "key",
          owner: "agent",
          blockedReason: "capability",
          why: "I can take it after all",
        },
      ]
    );
    expect(merged.owner).toBe("agent");
    expect(merged.blockedReason).toBe("capability");
    expect(merged.why).toBe("I can take it after all");
    expect(merged.icon).toBe("key");
  });

  it("reports every violation in one call, not just the first", () => {
    const violations = detectServerStampedWrites(
      [storedSlot()],
      [{ kind: "doc", label: LABEL, status: "done", attestedBy: "antoine" }]
    );
    expect(violations.map((v) => v.field).sort()).toEqual([
      "attestedBy",
      "status",
    ]);
  });
});

/**
 * The MCP door's ADVERTISED schema. A field a model is told about is a field it
 * will try to send — the `status` enum sat directly above the `owner` property
 * that explains blocking, which is as close to an instruction as a schema gets.
 *
 * Read off the real tool definition rather than the source text: a regex over
 * this file would be one JSDoc away from blindness, and the thing that matters
 * is what the model RECEIVES.
 */
describe("tripwire: the MCP door advertises no server-stamped field", () => {
  it("no expectedOutputs item schema exposes a stamp", async () => {
    const { tools } = await import("../routers/mcp/tools/index.js");
    const list = await tools.list();
    const stamped = new Set<string>(SERVER_STAMPED_OUTPUT_FIELDS);

    // Non-vacuity: the scan must actually find the schemas it judges.
    let inspected = 0;
    let handOffDoors = 0;
    for (const tool of list) {
      const schema = tool.inputSchema as
        { properties?: Record<string, unknown> } | undefined;
      // `outcomes` is the declaration an agent is told to use; the deprecated
      // `expectedOutputs` alias is advertised loose on the session doors.
      const outputs = (schema?.properties?.outcomes ??
        schema?.properties?.expectedOutputs) as
        { items?: { properties?: Record<string, unknown> } } | undefined;
      const props = outputs?.items?.properties;
      if (!props) continue;
      inspected += 1;
      // `key` is stamped on a legacy expectedOutputs slot, but on an `outcomes`
      // declaration it is the stable id the agent names (completeOutput).
      // `outputKey` is stamped on a GRADE slot, but on an `outcomes`
      // declaration it is a fact's criterion pairing (finding 09ba3d2d),
      // stored on the criterion and refused on a deliverable: the test below
      // proves it never reaches a slot.
      const outcomeOwned = new Set(["key", "outputKey"]);
      const advertised = Object.keys(props).filter(
        (k) =>
          stamped.has(k) &&
          !(outcomeOwned.has(k) && schema?.properties?.outcomes)
      );
      expect(
        advertised,
        `${tool.name} advertises a server-stamped field`
      ).toEqual([]);
      // And a slot that can be HANDED to the person (it advertises
      // `blockedReason`: the session doors) still advertises what an agent IS
      // meant to send. A playbook TEMPLATE's slots (`synap_create_playbook`,
      // `playbookStageSchema`, e692fe363) declare no owner and are judged by
      // the stamp check above only.
      if ("blockedReason" in props) {
        handOffDoors += 1;
        expect(Object.keys(props), tool.name).toContain("owner");
      }
    }
    expect(inspected).toBeGreaterThanOrEqual(3);
    expect(handOffDoors).toBeGreaterThanOrEqual(2);
  });

  it("an outcome's `outputKey` never reaches a slot (why it is not a stamp there)", async () => {
    const { outcomeDeclarationsSchema, splitOutcomes } =
      await import("../services/focus-sessions/outcome-declarations.js");
    // On a fact: stored on the criterion only; the fact files no slot.
    const fact = splitOutcomes(
      outcomeDeclarationsSchema.parse([
        { label: "Reads right", kind: "fact", outputKey: "copy" },
      ])
    );
    expect(fact.expectedOutputs).toEqual([]);
    expect(fact.criteria[0]?.outputKey).toBe("copy");
    // On a deliverable (a slot): refused, nothing parsed.
    expect(
      outcomeDeclarationsSchema.safeParse([
        { label: "Copy", kind: "document", outputKey: "other" },
      ]).success
    ).toBe(false);
  });
});
