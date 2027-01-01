import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE: every fact the request store holds is classified for the
 * needs-you key (`attentionReadKey`, `services/signals/attention-share.ts`).
 *
 * The needs-you read is kept a few seconds per key, so a request-store fact
 * a read floor depends on and the key leaves out would serve one key's
 * answer to another. The store's getters are a hand list in
 * `requestReadFacts()` (signals.ts); this test DERIVES the getters from the
 * store module (every exported function, other than a `run…` entry, whose
 * body reads `storage.getStore()`), so a getter added there turns this red
 * until it is classified below: KEYED (and then it must be called in
 * `requestReadFacts()`), or not a read input, with the reason.
 *
 * What it does not see: a floor that reads the store through a getter that
 * calls another getter (it is classified by the getter it calls), and
 * whether a fact classified "not a read input" is really never read by a
 * needs-you floor: that is the reason written beside it, checked by review.
 */

const STORE = fileURLToPath(
  new URL(
    "../../../database/src/utils/request-write-context.ts",
    import.meta.url
  )
);
const SIGNALS = fileURLToPath(
  new URL("../routers/signals.ts", import.meta.url)
);

/** Called in `requestReadFacts()`: part of the key. */
const KEYED = [
  "getRequestGrant",
  "getRequestPersonGrant",
  "getActingAgentUserId",
  "getRequestApiKeyId",
  "isProbeWriteContext",
  "getDelegatedTurnAgent",
  "getTurnCallerAgentUserId",
  "getTurnChannelId",
];

/** Read only where a write is made, filed, approved or reported. */
const NOT_A_READ_INPUT: Record<string, string> = {
  personGrantBuiltFor:
    "which person the grant was built for: only avoids a second build (the grant itself is keyed)",
  heldPersonGrants:
    "the entries a changed role replaces (the grant in force is keyed)",
  getRequestViewerMask:
    "hidden fields leave at the answer's exit (maskAnswer), never inside the shared read; the mask follows the person's roles, whose grant is keyed",
  isInsideAutomationRun: "whether a write may stand for a person's approval",
  approvesNoDefinition: "whether a write may stand for a person's approval",
  isApprovedAct: "whether a write is what a person already approved",
  getApprovedRequest:
    "whose accounts and keys an approval being applied may use, and whose what it makes is",
  derivedReceiptProjectFor: "where a write is filed (the derived receipt)",
  getDerivedSessionId: "where a write is filed (the guessed session)",
  getNamedSessionId: "where a write is filed (the named session)",
  isRunSession: "where a write is filed (is it the session of its own run)",
  getConnectionSpaceId: "where a write is filed (the space of the connection)",
  getBoundingKey: "which key a refused write or a question asks to widen",
  getRequestClientKey: "which client wrote: the runner and session records",
  getRequestClientName:
    "how the standing rules went out (prompt, run): the served stamp",
  getRequestConversationCwd: "what a client reports about itself, recorded",
  getRequestProcess: "what a client reports about itself, recorded",
  getRequestRunnerState: "what a client reports about itself, recorded",
  conversationCwdPatch: "what a client reports about itself, recorded",
  getRequestReportedModel: "what a client reports about itself, recorded",
  getRequestRunReport: "what a worker reports about its run, recorded",
  recordWriteSessionFiling: "the write ledger",
  recordFiledProposal: "the write ledger",
  getOpenSupersedes: "the failed proposal a filing replaces",
  getHeldWritesApprovedBy: "the replay of an approved held-writes pack",
  sendOrHoldNotice: "notices held until a write commits",
  holdsNotices: "notices held until a write commits",
};

/** Exported non-`run…` functions of the store module that read the store. */
function storeGetters(src: string): string[] {
  const names: string[] = [];
  const head = /^export (?:async )?function (\w+)/gm;
  const starts = [...src.matchAll(head)];
  starts.forEach((m, i) => {
    const body = src.slice(m.index, starts[i + 1]?.index ?? src.length);
    const name = m[1]!;
    if (!name.startsWith("run") && body.includes("storage.getStore()")) {
      names.push(name);
    }
  });
  return names;
}

function requestReadFactsBody(src: string): string {
  const start = src.indexOf("function requestReadFacts(");
  expect(start).toBeGreaterThan(-1);
  return src.slice(start, src.indexOf("\n}\n", start));
}

describe("needs-you key: request-store facts", () => {
  const getters = storeGetters(readFileSync(STORE, "utf8"));

  it("self-check: the scan finds the known getters", () => {
    expect(getters).toEqual(
      expect.arrayContaining([
        "getRequestGrant",
        "getActingAgentUserId",
        "getRequestApiKeyId",
        "getRequestClientKey",
      ])
    );
    expect(getters.length).toBeGreaterThanOrEqual(20);
  });

  it("every getter of the store is classified", () => {
    const classified = new Set([...KEYED, ...Object.keys(NOT_A_READ_INPUT)]);
    expect(getters.filter((g) => !classified.has(g))).toEqual([]);
  });

  it("no classification names a getter the store no longer has", () => {
    const known = new Set(getters);
    expect(
      [...KEYED, ...Object.keys(NOT_A_READ_INPUT)].filter((g) => !known.has(g))
    ).toEqual([]);
  });

  it("every KEYED getter is called in requestReadFacts()", () => {
    const body = requestReadFactsBody(readFileSync(SIGNALS, "utf8"));
    expect(KEYED.filter((g) => !body.includes(`${g}()`))).toEqual([]);
  });
});
