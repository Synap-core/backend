/**
 * ONE CARD PER MISSING PERMISSION (plan aad5dabc S1): the key's access
 * request is the person's only card for a permission it lacks.
 *
 *  - fold: a question handed to the person on a missing `permission`, while
 *    the asking key has an open access request, is filed `merged` into it:
 *    no owed card, no push (`fileAskList` check 0);
 *  - card: the request's needs-you row says what was blocked and what the
 *    key needs ("For "<work>", API key "K" needs: Run tools"), one message
 *    of the vocabulary door;
 *  - re-run: Allow runs again the latest failed run per automation, never
 *    one a newer run already followed (`pickBlockedRuns`).
 *
 * Negative control: drop check 0 from `checkOne`, the title from
 * `signalFromAccessWiden`, or the "newest run overall" filter from
 * `pickBlockedRuns`, and the matching rows go red.
 */
import { describe, expect, it } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  accessRequestFoldedInto,
  fileAskList,
  mergedIntoAccessRequestBeforeFiling,
} from "../focus-sessions/file-ask-list.js";
import { projectOwedSlots } from "../focus-sessions/owed-outputs.js";
import { newlyOwedSlots } from "../focus-sessions/notify-needs-you.js";
import { questionCountsOf } from "../focus-sessions/question-counts.js";
import {
  accessWidenTitle,
  signalFromAccessWiden,
} from "../signals/needs-you-union.js";
import { pickBlockedRuns } from "./rerun-blocked.js";
import { resolveAccessWidenTitle } from "@synap-core/types/vocabulary";

const REQUEST = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-21T09:00:00.000Z");

const permissionAsk = (extra: Partial<ExpectedOutput> = {}): ExpectedOutput =>
  ({
    kind: "decision",
    label: "Grant capability.run to this run",
    owner: "human",
    blockedReason: "permission",
    why: "The run's key cannot run tools.",
    ask: {
      mode: "choose",
      options: [
        { label: "Grant capability.run", recommended: true },
        { label: "Run the searches yourself" },
      ],
    },
    ...extra,
  }) as ExpectedOutput;

const owedCards = (slots: ExpectedOutput[]) =>
  projectOwedSlots(
    {
      id: "s1",
      goal: "Nightly sources",
      status: "active",
      workspaceId: null,
      projectId: null,
      expectedOutputs: slots,
    } as never,
    NOW
  );

describe("fold: a permission ask joins the key's open access request", () => {
  it("is filed merged into the request: no card, no push, counted merged", () => {
    const ask = permissionAsk();
    const after = fileAskList([], [ask], {
      door: "output_mutations",
      context: { now: NOW, openAccessRequestId: REQUEST },
    });
    expect(accessRequestFoldedInto(after[0])).toBe(REQUEST);
    expect(after[0]).toMatchObject({
      retiredReason: "merged",
      resolvedBy: { ref: `access_request:${REQUEST}`, to: "merged" },
    });
    // Reachability: the person gets no card and no push for it.
    expect(owedCards(after)).toEqual([]);
    expect(newlyOwedSlots([], after)).toEqual([]);
    expect(questionCountsOf(after).merged).toBe(1);
    expect(mergedIntoAccessRequestBeforeFiling([], after)).toEqual([
      { label: ask.label, requestId: REQUEST },
    ]);
  });

  it("the block door folds a blocked deliverable the same way", () => {
    const after = fileAskList(
      [{ kind: "document", label: "Soirées collectées" } as ExpectedOutput],
      [
        {
          kind: "document",
          label: "Soirées collectées",
          owner: "human",
          blockedReason: "permission",
        } as ExpectedOutput,
      ],
      { door: "block", context: { now: NOW, openAccessRequestId: REQUEST } }
    );
    expect(accessRequestFoldedInto(after[0])).toBe(REQUEST);
    expect(owedCards(after)).toEqual([]);
  });

  it("with no open request, the ask is filed as asked (one card)", () => {
    const after = fileAskList([], [permissionAsk()], {
      door: "output_mutations",
      context: { now: NOW },
    });
    expect(after[0]?.retiredAt).toBeUndefined();
    expect(owedCards(after)).toHaveLength(1);
  });

  it("another reason is never folded into the request", () => {
    const after = fileAskList(
      [],
      [permissionAsk({ blockedReason: "credential" })],
      {
        door: "output_mutations",
        context: { now: NOW, openAccessRequestId: REQUEST },
      }
    );
    expect(accessRequestFoldedInto(after[0])).toBeNull();
    expect(owedCards(after)).toHaveLength(1);
  });

  it("an ask already open before this write is left as it is", () => {
    const open = permissionAsk();
    const after = fileAskList([open], [open], {
      door: "output_mutations",
      context: { now: NOW, openAccessRequestId: REQUEST },
    });
    expect(after[0]?.retiredAt).toBeUndefined();
  });
});

describe("card: the request says what was blocked and what the key needs", () => {
  const row = {
    id: REQUEST,
    keyName: "Nightly key",
    holderName: "Bordeaux agent",
    updatedAt: NOW,
    permissions: ["capability.run"],
    blocked: "Soirées collectées pour le 2026-12-20",
  };

  it("names the blocked work, the key and the permission in words", () => {
    expect(signalFromAccessWiden(row, NOW).title).toBe(
      'For "Soirées collectées pour le 2026-12-20", API key "Nightly key" needs: Run tools'
    );
  });

  it("without a blocked run on file it still names the key and the permission", () => {
    expect(accessWidenTitle({ ...row, blocked: null })).toBe(
      'API key "Nightly key" needs: Run tools'
    );
  });

  it("carries what a row's Allow may send only when the title names all of it", () => {
    const asks = (permissions: string[]) =>
      signalFromAccessWiden({ ...row, permissions }, NOW).access?.asks;
    expect(asks(["capability.run", "agent.read"])).toEqual([
      "capability.run",
      "agent.read",
    ]);
    expect(
      asks(["capability.run", "agent.read", "document.update"])
    ).toBeUndefined();
    expect(asks([])).toBeUndefined();
  });

  it("names two permissions, then how many more", () => {
    expect(
      accessWidenTitle({
        ...row,
        blocked: null,
        permissions: ["capability.run", "agent.read", "document.update"],
      })
    ).toMatch(/^API key "Nightly key" needs: .+, .+ and 1 more$/);
  });
});

describe("card words: one message per locale (the vocabulary door)", () => {
  it("says it in French, with the count of the permissions left out", () => {
    expect(
      resolveAccessWidenTitle({
        key: "Clé du soir",
        work: "Soirées collectées",
        needs: ["Run tools"],
        more: 2,
        locale: "fr",
      })
    ).toBe(
      "Pour «\u00a0Soirées collectées\u00a0», la clé API «\u00a0Clé du soir\u00a0» a besoin de\u00a0: Run tools et 2 de plus"
    );
  });
});

describe("re-run: the latest failed run per automation, never a past one", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h));
  it("keeps the newest blocked run of each automation when it is still its newest run", () => {
    const picks = pickBlockedRuns(
      [
        {
          automationId: "a",
          automationRunId: "a-15",
          subjectEntityId: null,
          startedAt: at(1),
        },
        {
          automationId: "a",
          automationRunId: "a-20",
          subjectEntityId: "e1",
          startedAt: at(20),
        },
        {
          automationId: "b",
          automationRunId: "b-19",
          subjectEntityId: null,
          startedAt: at(19),
        },
      ],
      new Map([
        ["a", "a-20"],
        // A newer run of `b` came after its blocked one: b stays failed.
        ["b", "b-21"],
      ])
    );
    expect(picks).toEqual([{ automationId: "a", subjectEntityId: "e1" }]);
  });
});
