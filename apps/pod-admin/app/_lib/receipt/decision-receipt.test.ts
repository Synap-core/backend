import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { afterEach, describe, expect, it } from "vitest";
import {
  batchApproveReceipt,
  batchRejectReceipt,
  decisionFailure,
  decisionReceipt,
  readApproveAnswer,
  unmailedIn,
  readRejectAnswer,
  undoFailureReceipt,
  undoReceipt,
} from "./decision-receipt";
import { fr } from "./copy";
import { PresenceDeclined } from "../presence/presence-model";

afterEach(() => setAmbientCatalogLocale("en"));

const BANNED = /Error|Oops|Please|Sorry|Something went wrong|proposal|pod\b/;

function words(r: { title: string; description?: string }): string {
  return `${r.title} ${r.description ?? ""}`;
}

describe("readApproveAnswer: what the pod answered an approve", () => {
  it("applied only when the answer says it applied", () => {
    expect(readApproveAnswer({ success: true })).toEqual({
      state: "applied",
      verb: "approve",
    });
    expect(
      readApproveAnswer({
        success: true,
        effect: { applied: "verified" },
      }).state
    ).toBe("applied");
  });

  it("a no-op and an approve of an approved request change nothing", () => {
    expect(
      readApproveAnswer({ success: true, effect: { applied: "none" } })
    ).toEqual({ state: "no_effect", verb: "approve", already: false });
    expect(readApproveAnswer({ success: true, alreadyApproved: true })).toEqual(
      { state: "no_effect", verb: "approve", already: true }
    );
  });

  it.each([
    ["no_mailer", /email can’t be sent from here/],
    ["no_answer", /may still arrive/],
    ["not_sent", /didn’t go/],
  ] as const)(
    "an approved share whose invitation email is %s says so",
    (emailIssue, words) => {
      const read = (emailSent: boolean) =>
        readApproveAnswer({
          success: true,
          effect: { applied: "verified" },
          invitation: { emailSent, emailIssue: emailSent ? null : emailIssue },
        });
      expect(read(false)).toEqual({
        state: "unmailed",
        verb: "approve",
        issue: emailIssue,
      });
      const r = decisionReceipt(read(false));
      expect(r).toMatchObject({ title: "Request approved", tone: "default" });
      expect(r.description).toMatch(words);
      expect(read(true).state).toBe("applied");
    }
  );

  it("names the way to a link that exists for what was shared, and none it doesn't know", () => {
    const said = (on?: "page" | "project") =>
      decisionReceipt(
        readApproveAnswer({
          success: true,
          invitation: { on, emailSent: false, emailIssue: "not_sent" },
        })
      ).description;
    expect(said("page")).toMatch(/stop sharing the page with them/);
    // A project share has no stop in the panel (`person-section.tsx`).
    expect(said("project")).toMatch(/no link to copy/);
    expect(said("project")).not.toMatch(/stop sharing/);
    expect(said()).not.toMatch(/link/);
  });

  it("a batch says how many invitations may not have been emailed", () => {
    const unmailed = unmailedIn([
      { invitation: { emailSent: false, emailIssue: "not_sent" } },
      { invitation: { emailSent: true, emailIssue: null } },
      {},
    ]);
    expect(unmailed).toBe(1);
    expect(
      batchApproveReceipt({ approved: 3, failed: 0, unmailed }).description
    ).toBe("1 invitation may not have been emailed.");
  });

  it("a partial application is not 'Request approved'", () => {
    expect(
      readApproveAnswer({
        success: true,
        refusals: ["The status stays as it is: a person moves it."],
      })
    ).toEqual({
      state: "partial",
      verb: "approve",
      left: 1,
      detail: "The status stays as it is: a person moves it.",
    });
    expect(
      readApproveAnswer({
        success: true,
        relationsFailed: [{ reason: "x" }, { reason: "y" }],
      })
    ).toEqual({ state: "partial", verb: "approve", left: 2 });
    const r = decisionReceipt(
      readApproveAnswer({ success: true, relationsFailed: [{}, {}] }),
      { revertable: true }
    );
    expect(r).toMatchObject({
      title: "Approved, but not all of it",
      description: "2 parts weren’t applied.",
      tone: "default",
      undo: true,
    });
    // A refusal that is not a sentence is counted, never shown.
    expect(
      decisionReceipt(
        readApproveAnswer({ success: true, refusals: ['{"code":"x"}'] })
      ).description
    ).toBe("1 part wasn’t applied.");
  });

  it("success false, or no success at all, is a failure", () => {
    expect(readApproveAnswer({ success: false }).state).toBe("failed");
    expect(readApproveAnswer({}).state).toBe("failed");
  });

  // Live 3 Dec 2026: a capture of five filed one item, and the toast said
  // "Couldn't approve this request. Nothing changed. Try again."
  it("a capture that filed part of itself says what landed and what needs you, never “nothing changed”", () => {
    const answer = {
      success: false,
      partial: {
        filed: 4,
        total: 5,
        needsYou: [
          {
            fix: {
              kind: "share_kind",
              kindName: "Source",
              spaceName: "Content OS",
            },
          },
        ],
      },
    };
    const r = decisionReceipt(readApproveAnswer(answer));
    expect(r).toEqual({
      title: "4 of 5 filed",
      description: "1 needs you: make Source usable in Content OS",
      tone: "default",
      undo: false,
    });
    expect(words(r)).not.toMatch(/Nothing changed|Couldn’t approve/);
    // Two items, one with no fix the pod can name: the count, and a door.
    const two = decisionReceipt(
      readApproveAnswer({
        success: false,
        partial: { filed: 1, total: 4, needsYou: [{}, {}] },
      })
    );
    expect(two).toMatchObject({
      title: "1 of 4 filed",
      description: "2 need you: open the request to fix it.",
    });
    expect(words(two)).not.toMatch(BANNED);
  });
});

describe("decisionReceipt: each outcome, its words", () => {
  it("an applied approve says so, with Undo only when the pod can take it back", () => {
    const outcome = readApproveAnswer({ success: true });
    const undoable = decisionReceipt(outcome, { revertable: true });
    expect(undoable).toMatchObject({
      title: "Request approved",
      tone: "success",
      undo: true,
    });
    expect(undoable.description).toMatch(/already sent stays sent/);

    for (const revertable of [false, null, undefined]) {
      const plain = decisionReceipt(outcome, { revertable });
      expect(plain).toEqual({
        title: "Request approved",
        tone: "success",
        undo: false,
      });
    }
  });

  it("an applied reject offers Undo (the request is reopened)", () => {
    const r = decisionReceipt(readRejectAnswer({ success: true }));
    expect(r).toMatchObject({ title: "Request rejected", undo: true });
  });

  it("every part left out is said, never 'nothing changed'", () => {
    const answer = {
      success: true,
      effect: { applied: "none" },
      refusals: ["one", "two"].map((n) => `Record ${n} ${"x ".repeat(90)}`),
    };
    const all = decisionReceipt(readApproveAnswer(answer), {
      revertable: true,
    });
    expect(all).toMatchObject({
      title: "Approved, but none of it went through",
      description: "2 parts weren’t applied.",
      undo: false,
    });
    expect(
      decisionReceipt(
        readApproveAnswer({ ...answer, refusals: ["It changed since."] })
      ).description
    ).toBe("It changed since.");
  });

  it("nothing changed is said, never 'approved', and has no Undo", () => {
    const none = decisionReceipt(
      readApproveAnswer({ success: true, effect: { applied: "none" } }),
      { revertable: true }
    );
    expect(none).toMatchObject({
      title: "Approved, but nothing changed",
      undo: false,
    });
    const already = decisionReceipt(
      readApproveAnswer({ success: true, alreadyApproved: true }),
      { revertable: true }
    );
    expect(already.title).toBe("Already approved: nothing changed");
    expect(already.undo).toBe(false);
  });

  it("a request ended as no longer needed says why, never as a failure", () => {
    const why =
      '"Acme" has moved to another status since this was asked, so nothing was started.';
    expect(
      decisionReceipt(
        readApproveAnswer({
          success: false,
          effect: { applied: "none", reason: why },
        }),
        { revertable: true }
      )
    ).toEqual({
      title: "Nothing was done",
      description: why,
      tone: "default",
      undo: false,
    });
  });

  it("a failure's title is ours; the pod's sentence only when the refusal is typed", () => {
    const typed = decisionReceipt(
      decisionFailure("approve", {
        message: "This request changed after you opened it.",
        data: { code: "CONFLICT" },
      })
    );
    expect(typed).toEqual({
      title: "Couldn’t approve this request",
      description: "This request changed after you opened it.",
      tone: "danger",
      undo: false,
    });

    // "Not now" is the person's choice: its own sentence, never a failure.
    expect(
      decisionReceipt(
        decisionFailure(
          "approve",
          new PresenceDeclined("Not approved: you didn’t confirm it’s you.")
        )
      )
    ).toEqual({
      title: "Not approved: you didn’t confirm it’s you.",
      tone: "default",
      undo: false,
    });

    const internal = decisionReceipt(
      decisionFailure("reject", {
        message: 'relation "proposals" does not exist',
        data: { code: "INTERNAL_SERVER_ERROR" },
      })
    );
    expect(internal.title).toBe("Couldn’t reject this request");
    expect(internal.description).toBe("Nothing changed. Try again.");

    const raw = decisionReceipt(
      decisionFailure("approve", {
        message: '[{"code":"invalid_type","path":["proposalId"]}]',
        data: { code: "BAD_REQUEST" },
      })
    );
    expect(raw.description).toBe("Nothing changed. Try again.");

    const answered = decisionReceipt(readApproveAnswer({ success: false }));
    expect(answered).toMatchObject({ tone: "danger", undo: false });
  });

  it("never speaks our words or blame words", () => {
    const receipts = [
      decisionReceipt(readApproveAnswer({ success: true }), {
        revertable: true,
      }),
      decisionReceipt(readRejectAnswer({ success: true })),
      decisionReceipt(readApproveAnswer({ success: false })),
      decisionReceipt(readRejectAnswer({ success: false })),
      decisionReceipt(
        readApproveAnswer({ success: true, effect: { applied: "none" } })
      ),
      undoReceipt({ success: true }),
      undoReceipt({ success: false }),
      undoReceipt({ success: false, nothingReverted: true }),
      undoFailureReceipt({
        message: "boom",
        data: { code: "INTERNAL_SERVER_ERROR" },
      }),
      batchRejectReceipt(3, 2),
      batchRejectReceipt(3, 0),
      batchApproveReceipt({ approved: 2, failed: 1 }),
      batchApproveReceipt({ approved: 0, failed: 2 }),
      decisionReceipt(readApproveAnswer({ success: true, refusals: ["x y"] })),
    ];
    for (const r of receipts) expect(words(r)).not.toMatch(BANNED);
  });
});

describe("undoReceipt: what the pod answered an Undo", () => {
  it("undone, partly, nothing, failed", () => {
    expect(undoReceipt({ success: true })).toMatchObject({
      title: "Decision undone",
      tone: "success",
    });
    expect(
      undoReceipt({ success: true, alreadyReverted: true } as never).title
    ).toBe("Decision undone");
    expect(
      undoReceipt({ success: true, partialFailures: ["a note (changed)"] })
        .title
    ).toBe("Partly undone");
    expect(
      undoReceipt({ success: true, skipped: [{ reason: "edited" }] }).title
    ).toBe("Partly undone");
    // `proposals.revert` answers `success: false` when some of it is still
    // live and the rest came back: a partial Undo, not a failed one.
    expect(
      undoReceipt({ success: false, partialFailures: ["Task (changed)"] })
    ).toMatchObject({ title: "Partly undone", tone: "default" });
    expect(undoReceipt({ success: false }).title).toBe("Partly undone");
    expect(undoReceipt({ success: false, nothingReverted: true }).title).toBe(
      "Nothing was undone"
    );
    // Only an Undo that threw failed.
    expect(
      undoFailureReceipt({ message: "boom", data: { code: "TIMEOUT" } })
    ).toMatchObject({ title: "Couldn’t undo this decision", tone: "danger" });
  });

  it("says what Undo cannot bring back", () => {
    expect(
      undoReceipt({
        success: true,
        permanent: { reason: "external_dispatched" },
      }).description
    ).toMatch(/already sent stays sent/);
  });

  it("an Undo is never itself undoable", () => {
    expect(undoReceipt({ success: true }).undo).toBe(false);
  });
});

describe("batchRejectReceipt: counts the pod's answer, not the rows picked", () => {
  it("all of them", () => {
    expect(batchRejectReceipt(3, 3)).toMatchObject({
      title: "Rejected 3 requests",
    });
    expect(batchRejectReceipt(1, 1).title).toBe("Rejected 1 request");
  });

  it("some of them, and why the rest were not", () => {
    const r = batchRejectReceipt(3, 2);
    expect(r.title).toBe("Rejected 2 of 3 requests");
    expect(r.description).toBe("1 was already decided or withdrawn.");
  });

  it("none of them is never 'Rejected 3'", () => {
    const r = batchRejectReceipt(3, 0);
    expect(r.title).toBe("Nothing rejected");
    expect(r.description).toBe("3 were already decided or withdrawn.");
  });
});

describe("batchApproveReceipt: per row, like the page lists them", () => {
  it("all, some, none", () => {
    expect(batchApproveReceipt({ approved: 2, failed: 0 })).toMatchObject({
      title: "Approved 2 requests",
      tone: "success",
    });
    expect(batchApproveReceipt({ approved: 1, failed: 0 }).title).toBe(
      "Approved 1 request"
    );
    const some = batchApproveReceipt({ approved: 2, failed: 1 });
    expect(some.title).toBe("Approved 2 of 3 requests");
    expect(some.description).toMatch(/^1 couldn’t be approved/);
    expect(some.tone).toBe("default");
    // Nothing approved is a failure: it waits until it is closed.
    expect(batchApproveReceipt({ approved: 0, failed: 2 })).toMatchObject({
      title: "Nothing approved",
      tone: "danger",
    });
  });
});

describe("batchApproveReceipt: one line, N applied, M refused, K need your input", () => {
  it("says the items Approve all left out for the person's input (decision d3bf0b7b)", () => {
    const r = batchApproveReceipt({ approved: 3, failed: 1, needsInput: 2 });
    expect(r.title).toBe("Approved 3 of 4 requests");
    expect(r.description).toBe(
      "1 couldn’t be approved: the reason is listed on the page. 2 need your input: they are listed on the page."
    );
    expect(
      batchApproveReceipt({ approved: 2, failed: 0, needsInput: 1 })
    ).toMatchObject({
      title: "Approved 2 requests",
      description: "1 needs your input: it is listed on the page.",
      tone: "success",
    });
  });
});

describe("batchApproveReceipt: a request no longer needed is not a failure", () => {
  it("is said apart, and never lowers what was approved", () => {
    expect(
      batchApproveReceipt({ approved: 2, failed: 0, notNeeded: 1 })
    ).toEqual({
      title: "Approved 2 requests",
      description: "1 was no longer needed, so nothing was done for it.",
      tone: "success",
      undo: false,
    });
    expect(
      batchApproveReceipt({ approved: 0, failed: 0, notNeeded: 2 })
    ).toMatchObject({ title: "Nothing was done", tone: "default" });
    expect(
      batchApproveReceipt({ approved: 0, failed: 1, notNeeded: 1 })
    ).toMatchObject({ title: "Nothing approved", tone: "danger" });
  });
});

describe("batch counts in French agree with their number", () => {
  it("one request is singular", () => {
    setAmbientCatalogLocale("fr");
    expect(batchRejectReceipt(3, 1).title).toBe("1 demande rejetée sur 3");
    expect(batchApproveReceipt({ approved: 1, failed: 2 }).title).toBe(
      "1 demande approuvée sur 3"
    );
  });
});

describe("the reject verb is the vocabulary door's, in French too", () => {
  it("every reject receipt says the door's verb, never a twin", () => {
    // The door's past verb ("Rejeté"), without its ending: the receipt
    // agrees it with "demande".
    const stem = resolveActionLabel("reject", "past", "fr")
      .toLowerCase()
      .slice(0, -1);
    const rejectKeys = (Object.keys(fr) as Array<keyof typeof fr>).filter(
      (k) => /^(reject|batchReject)\./.test(k) && !/Hint$/.test(k)
    );
    expect(rejectKeys.length).toBeGreaterThan(3);
    for (const k of rejectKeys) {
      expect(fr[k].toLowerCase(), k).toContain(stem);
      expect(fr[k], k).not.toMatch(/refus/i);
    }
  });
});
