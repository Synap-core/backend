import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import type { SourceRemedy } from "@synap-core/types/failures";
import { SOURCE_CATALOGS } from "./source-copy";
import {
  connectionRows,
  editableTests,
  hasTrail,
  isUnreadableSkip,
  landedNoun,
  lastRunSkippedLine,
  landsIn,
  membersSentence,
  outcomeTone,
  rereadDefaultDate,
  rereadInvitation,
  rowsOfKind,
  ruleFormProblem,
  ruleFromForm,
  ruleKeyFor,
  ruleLabelMap,
  ruleLines,
  ruleTemplates,
  rulesOffered,
  skipReasonLabel,
  skipWhy,
  skipWhyWords,
  skippedItemLabel,
  sourceConnections,
  sourceState,
  toggleRule,
  trialView,
  unchangedCount,
  upsertRule,
  type IntakeRuleInput,
  type SyncRowInput,
  replacingHref,
} from "./source-page-model";

const row = (over: Partial<SyncRowInput> = {}): SyncRowInput => ({
  provider: "google",
  sourceName: "Google",
  kind: "email.thread",
  enabled: true,
  workspaceId: "ws-1",
  connectionId: "c-1",
  keepSyncing: { enabled: false, available: false },
  ...over,
});

const promotions: IntakeRuleInput = {
  key: "promotions",
  label: "Promotions",
  description: "Mail Gmail files under Promotions",
  when: [
    { any: "messages", path: "labelIds", contains: "CATEGORY_PROMOTIONS" },
  ],
};
const newsletters: IntakeRuleInput = {
  key: "newsletters",
  label: "Newsletters",
  when: [{ any: "messages", path: "headers[name=List-Unsubscribe].value" }],
};
const automated: IntakeRuleInput = {
  key: "automated-senders",
  label: "Automated senders",
  description: "Mail from no-reply and notification addresses",
  when: [
    {
      any: "messages",
      path: "headers[name=From].value",
      matches: ["*no-reply@*", "*noreply@*"],
    },
  ],
};

describe("sourceState", () => {
  it("keeps only this connection's rows", () => {
    const rows = [row(), row({ connectionId: "c-2" }), row({ kind: "event" })];
    expect(connectionRows(rows, ["c-1"])).toHaveLength(2);
  });

  it("groups the caller's rows by connection, leaving out a row with none", () => {
    const groups = sourceConnections([
      row(),
      row({ kind: "event" }),
      row({ connectionId: "c-2", provider: "canva", kind: "design" }),
      row({ connectionId: undefined }),
    ]);
    expect(
      groups.map((g) => [g.connectionId, g.provider, g.kinds, g.rows.length])
    ).toEqual([
      ["c-1", "google", ["email.thread", "event"], 2],
      ["c-2", "canva", ["design"], 1],
    ]);
  });

  it("a source is named by the pod's ONE name, never its tool's broker name (defect 6)", () => {
    const [google] = sourceConnections([row({ sourceName: "Google" })]);
    expect(google!.sourceName).toBe("Google");
  });

  it("is not started when no kind ran, and offers to choose the rules", () => {
    const s = sourceState([row(), row({ kind: "event" })], {
      rulesOffered: true,
    });
    expect(s.phase).toBe("not_started");
    expect(s.primary).toEqual({ kind: "choose" });
  });

  it("offers nothing when no rule is suggested and nothing waits", () => {
    const s = sourceState([row({ phase: "synced", lastRunAt: "2026-12-17" })], {
      rulesOffered: false,
    });
    expect(s.phase).toBe("synced");
    expect(s.tone).toBe("healthy");
    expect(s.primary).toEqual({ kind: "none" });
    expect(s.lastRunAt).toBe("2026-12-17");
  });

  it("is not up to date while the records inside its records are missing", () => {
    const members = {
      kind: "record.track",
      parents: { done: 1, known: 3 },
      read: 10,
      announced: null,
      filling: true,
      failed: 0,
    };
    const phaseOf = (over: Partial<SyncRowInput>) =>
      sourceState([row({ phase: "synced", ...over })], { rulesOffered: false });
    expect(phaseOf({ members })).toMatchObject({
      phase: "fetching",
      missing: {
        parentKind: "email.thread",
        members,
        stopped: false,
        detail: null,
      },
    });
    expect(phaseOf({ members: { ...members, error: "held" } }).phase).toBe(
      "waiting"
    );
    expect(phaseOf({ members: { ...members, filling: false } })).toMatchObject({
      phase: "synced",
      missing: null,
    });
    // A kind turned off, or something more pressing, is not about them.
    expect(phaseOf({ members, enabled: false }).missing).toBeNull();
    expect(
      phaseOf({ members, phase: "review_ready", proposalId: "p" }).missing
    ).toBeNull();
  });

  it("puts one waiting import first, with its proposal as the door", () => {
    const s = sourceState(
      [
        row({ phase: "review_ready", proposalId: "p-1" }),
        row({ kind: "event", phase: "synced" }),
      ],
      { rulesOffered: true }
    );
    expect(s.phase).toBe("review_ready");
    expect(s.tone).toBe("stale");
    expect(s.primary).toEqual({ kind: "review", proposalIds: ["p-1"] });
  });

  it("names every waiting import once", () => {
    const s = sourceState(
      [
        row({ phase: "review_ready", proposalId: "p-1" }),
        row({ kind: "event", phase: "review_ready", proposalId: "p-2" }),
        row({ kind: "contact", phase: "review_ready", proposalId: "p-2" }),
      ],
      { rulesOffered: false }
    );
    expect(s.primary).toEqual({ kind: "review", proposalIds: ["p-1", "p-2"] });
  });

  it("names a failure by its remedy, with its one action, before what waits", () => {
    const s = sourceState(
      [
        row({
          phase: "failed",
          error: "403",
          failure: {
            remedy: "permission",
            enableProposalId: "p-enable",
            next: { kind: "enable", hint: "Turn on Gmail", url: "/x" },
          },
        }),
        row({ kind: "event", phase: "review_ready", proposalId: "p-1" }),
      ],
      { rulesOffered: true }
    );
    expect(s.phase).toBe("failed");
    expect(s.tone).toBe("down");
    expect(s.failure).toEqual({
      remedy: "permission",
      action: { kind: "permission", proposalId: "p-enable", href: "/x" },
      detail: "403",
      retryAt: null,
    });
    expect(s.primary).toEqual({ kind: "remedy", failure: s.failure });
  });

  it("a raw developer string is never the headline: it is only the detail", () => {
    const raw =
      "gmail_get_thread refused: code skill not permitted for connection selector";
    const s = sourceState(
      [row({ phase: "failed", error: raw, failure: { remedy: "our_bug" } })],
      { rulesOffered: false }
    );
    expect(s.failure).toMatchObject({ remedy: "our_bug", detail: raw });
    // The view holds no field a header could print the raw text from but
    // `detail` (behind "Details").
    expect(Object.keys(s).sort()).toEqual(
      ["failure", "lastRunAt", "missing", "phase", "primary", "tone"].sort()
    );
    expect(s.missing).toBeNull();
  });

  it("the raw reason members stopped is only their detail, never in their sentence", () => {
    const raw = 'The link type "holds" is not declared: no member was read';
    const { missing } = sourceState(
      [
        row({
          phase: "synced",
          kind: "record.playlist",
          members: {
            kind: "record.track",
            parents: { done: 1, known: 3 },
            read: 10,
            announced: null,
            filling: true,
            failed: 0,
            error: raw,
          },
        }),
      ],
      { rulesOffered: false }
    );
    const { detail, ...shown } = missing!;
    expect(detail).toBe(raw);
    expect(JSON.stringify(shown)).not.toContain("not declared");
    expect(membersSentence(missing!, createT("en", SOURCE_CATALOGS))).toBe(
      "Some tracks did not come in: 1 of 3 playlists done."
    );
  });

  it("a failure nobody classified is ours (founder default 1), and offers to sync again", () => {
    const s = sourceState([row({ phase: "failed", error: "boom" })], {
      rulesOffered: false,
    });
    expect(s.failure).toEqual({
      remedy: "our_bug",
      action: { kind: "sync", notBefore: null },
      detail: "boom",
      retryAt: null,
    });
  });

  it("a rate limit waits until the time the provider named", () => {
    const s = sourceState(
      [
        row({
          phase: "failed",
          error: "429",
          failure: { remedy: "rate_limit", retryAt: "2026-12-19T13:00:00Z" },
        }),
      ],
      { rulesOffered: false }
    );
    expect(s.failure?.action).toEqual({
      kind: "sync",
      notBefore: "2026-12-19T13:00:00Z",
    });
    expect(s.failure?.retryAt).toBe("2026-12-19T13:00:00Z");
  });

  it("a provider setup carries the provider's own link", () => {
    const s = sourceState(
      [
        row({
          phase: "failed",
          failure: {
            remedy: "provider_setup",
            setupUrl: "https://console.developers.google.com/apis/api/gmail",
          },
        }),
      ],
      { rulesOffered: false }
    );
    expect(s.failure?.action).toEqual({
      kind: "provider_setup",
      href: "https://console.developers.google.com/apis/api/gmail",
    });
  });

  it("a permission granted since only needs the next run", () => {
    const s = sourceState(
      [
        row({
          phase: "failed",
          failure: { remedy: "permission", resolved: true },
        }),
      ],
      { rulesOffered: false }
    );
    expect(s.failure?.remedy).toBe("temporary");
    expect(s.failure?.action).toEqual({ kind: "sync", notBefore: null });
  });

  it("a failed kind that is turned off never colours the source", () => {
    const s = sourceState(
      [
        row({ phase: "synced", lastRunAt: "2026-12-18" }),
        row({
          kind: "event",
          enabled: false,
          phase: "failed",
          error: "old",
          failure: { remedy: "our_bug" },
        }),
      ],
      { rulesOffered: false }
    );
    expect(s.phase).toBe("synced");
    expect(s.failure).toBeNull();
  });

  it("says a lost sign-in before anything else, with no dead button", () => {
    const s = sourceState(
      [
        row({
          connectionState: "needs_reauth",
          phase: "review_ready",
          proposalId: "p",
        }),
      ],
      { rulesOffered: true }
    );
    expect(s.phase).toBe("needs_reauth");
    // Reconnect, with no door known: the sentence says where, no dead button.
    expect(s.failure?.remedy).toBe("reconnect");
    expect(s.failure?.action).toEqual({ kind: "reconnect", href: null });
  });

  it("is paused when every kind is off", () => {
    const s = sourceState(
      [
        row({ enabled: false, phase: "synced" }),
        row({ kind: "event", enabled: false }),
      ],
      { rulesOffered: true }
    );
    expect(s.phase).toBe("paused");
    expect(s.primary).toEqual({ kind: "none" });
  });
});

describe("intake rules draft", () => {
  it("offers to choose only when the person has no rule and the tool suggests some", () => {
    expect(
      rulesOffered([{ kind: "a", exclude: [], suggested: [promotions] }])
    ).toBe(true);
    expect(
      rulesOffered([
        { kind: "a", exclude: [promotions], suggested: [promotions] },
      ])
    ).toBe(false);
    expect(rulesOffered([{ kind: "a", exclude: [], suggested: [] }])).toBe(
      false
    );
  });

  it("lists suggestions first, on when held, then the person's own", () => {
    const mine = { ...newsletters, key: "github", label: "GitHub" };
    const lines = ruleLines([mine, promotions], [promotions, automated]);
    expect(lines.map((l) => [l.rule.key, l.on, l.suggested])).toEqual([
      ["promotions", true, true],
      ["automated-senders", false, true],
      ["github", true, false],
    ]);
  });

  it("shows the person's edited copy of a suggestion", () => {
    const edited = { ...automated, label: "Robots" };
    const [line] = ruleLines([edited], [automated]);
    expect(line?.rule.label).toBe("Robots");
  });

  it("turns a rule on once and off by its key", () => {
    const on = toggleRule([], promotions, true);
    expect(toggleRule(on, promotions, true)).toEqual([promotions]);
    expect(toggleRule(on, promotions, false)).toEqual([]);
  });

  it("writes an edited rule in its place, a new one at the end", () => {
    const edited = { ...promotions, label: "Ads" };
    expect(
      upsertRule([promotions, newsletters], edited, "promotions").map(
        (r) => r.label
      )
    ).toEqual(["Ads", "Newsletters"]);
    expect(upsertRule([promotions], automated, null).map((r) => r.key)).toEqual(
      ["promotions", "automated-senders"]
    );
  });

  it("makes a valid, unique key from a name", () => {
    expect(ruleKeyFor("Skip GitHub notifications!", new Set())).toBe(
      "skip-github-notifications"
    );
    expect(ruleKeyFor("Réunions", new Set())).toBe("reunions");
    expect(ruleKeyFor("Promotions", new Set(["promotions"]))).toBe(
      "promotions-2"
    );
    expect(ruleKeyFor("!!!", new Set())).toBe("rule");
    const long = ruleKeyFor("a".repeat(200), new Set());
    expect(long).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
  });

  it("edits only the values a condition tests, never a presence test", () => {
    expect(editableTests(newsletters)).toEqual([]);
    expect(editableTests(promotions)).toEqual([
      { index: 0, test: "contains", value: "CATEGORY_PROMOTIONS" },
    ]);
    expect(editableTests(automated)).toEqual([
      { index: 0, test: "matches", value: "*no-reply@*\n*noreply@*" },
    ]);
    expect(ruleTemplates([newsletters, automated, automated])).toEqual([
      automated,
    ]);
  });

  it("makes a rule from another's conditions with the values given", () => {
    const made = ruleFromForm(automated, {
      key: "github",
      label: " GitHub ",
      values: [
        {
          index: 0,
          test: "matches",
          value: "notifications@github.com\n, *@github.com ",
        },
      ],
    });
    expect(made).toEqual({
      key: "github",
      label: "GitHub",
      when: [
        {
          any: "messages",
          path: "headers[name=From].value",
          matches: ["notifications@github.com", "*@github.com"],
        },
      ],
    });
    // The source rule is untouched.
    expect(automated.when[0]?.matches).toEqual(["*no-reply@*", "*noreply@*"]);
  });

  it("keeps a description only while the rule says what it said", () => {
    const same = ruleFromForm(automated, {
      key: automated.key,
      label: "Automated senders",
      values: editableTests(automated),
    });
    expect(same.description).toBe(automated.description);
  });

  it("refuses a nameless rule or an empty value", () => {
    expect(ruleFormProblem(" ", [])).toBe("needsName");
    expect(
      ruleFormProblem("x", [{ index: 0, test: "matches", value: " ,\n" }])
    ).toBe("needsValue");
    expect(
      ruleFormProblem("x", [{ index: 0, test: "equals", value: "a" }])
    ).toBeNull();
  });
});

describe("skips in words", () => {
  const labels = ruleLabelMap([
    { kind: "email.thread", exclude: [promotions], suggested: [automated] },
  ]);

  it("names a person's rule by its name and the tool's own as one phrase", () => {
    expect(skipReasonLabel("intake_rule:promotions", labels, "tool")).toBe(
      "Promotions"
    );
    expect(
      skipReasonLabel("intake_rule:automated-senders", labels, "tool")
    ).toBe("Automated senders");
    expect(skipReasonLabel("skip_when:labelIds", labels, "tool")).toBe("tool");
    expect(skipReasonLabel("no_identity", labels, "tool")).not.toBe(
      "no_identity"
    );
  });

  it("reads a dry run: skipped = read - come in, parts largest first", () => {
    const view = trialView(
      {
        read: 50,
        comeIn: 38,
        skippedByMapping: 1,
        skippedByRule: { promotions: 9, "automated-senders": 2, gone: 0 },
      },
      labels,
      "its tool’s own rules"
    );
    expect(view).toEqual({
      read: 50,
      comeIn: 38,
      skipped: 12,
      parts: [
        { label: "Promotions", n: 9 },
        { label: "Automated senders", n: 2 },
        { label: "its tool’s own rules", n: 1 },
      ],
    });
  });
});

describe("feed rows", () => {
  const base = {
    id: "e-1",
    at: "2026-12-17T10:00:00Z",
    kind: "email.thread",
    item: { provider: "gmail", externalId: "t-1", url: null },
    landed: {
      type: "entity" as const,
      id: "x",
      title: "Claire",
      profileSlug: "person",
      workspaceId: "ws",
    },
  };

  it("marks what waits as needing you and a skip as quiet", () => {
    expect(outcomeTone("created")).toBe("healthy");
    expect(outcomeTone("waiting")).toBe("stale");
    expect(outcomeTone("skipped")).toBe("unknown");
  });

  it("names a skipped item by its subject and sender, its id only when its sample kept neither", () => {
    const item = {
      provider: "google",
      externalId: "18c2f0a9d1e4b7",
      url: null,
    };
    expect(
      skippedItemLabel({ ...item, title: "Q1 invoice", from: "Ana Lopez" })
    ).toEqual({ title: "Q1 invoice", from: "Ana Lopez", id: null });
    // A sender alone still names it: no id.
    expect(skippedItemLabel({ ...item, from: "deals@shop.example" })).toEqual({
      title: null,
      from: "deals@shop.example",
      id: null,
    });
    // A sample stored before samples carried names: the id is the fallback.
    expect(skippedItemLabel(item)).toEqual({
      title: null,
      from: null,
      id: "18c2f0a9d1e4b7",
    });
    // Blank names are no names.
    expect(skippedItemLabel({ ...item, title: "  ", from: "" })).toEqual({
      title: null,
      from: null,
      id: "18c2f0a9d1e4b7",
    });
  });

  it("reads a trail only for what a sync run wrote", () => {
    expect(hasTrail({ ...base, outcome: "created", via: "sync" })).toBe(true);
    expect(hasTrail({ ...base, outcome: "created", via: "first_import" })).toBe(
      false
    );
    expect(
      hasTrail({ ...base, outcome: "skipped", via: "intake", landed: null })
    ).toBe(false);
  });
});

describe("what comes in, per kind", () => {
  it("a pod-wide kind lands in the pod, never 'in no space' (defect 10)", () => {
    expect(landsIn(row({ landsScope: "pod", workspaceId: null }))).toEqual({
      kind: "pod",
    });
    expect(landsIn(row({ landsScope: "channel" }))).toEqual({
      kind: "channel",
    });
    expect(
      landsIn(row({ landsScope: "workspace", workspaceId: "ws-1" }))
    ).toEqual({ kind: "space", workspaceId: "ws-1" });
    expect(landsIn(row({ workspaceId: null }))).toEqual({ kind: "pod" });
  });

  it("invites to bring a kind in again after a truncated first import or a rate limit", () => {
    expect(
      rereadInvitation(
        row({ firstImportTruncated: { itemLimit: 100, windowDays: 30 } })
      )
    ).toEqual({ reason: "truncated", itemLimit: 100, windowDays: 30 });
    expect(
      rereadInvitation(
        row({ phase: "failed", failure: { remedy: "rate_limit" } })
      )
    ).toEqual({ reason: "rate_limited" });
    expect(rereadInvitation(row({ phase: "synced" }))).toBeNull();
    // A kind turned off is not invited.
    expect(
      rereadInvitation(
        row({
          enabled: false,
          phase: "failed",
          failure: { remedy: "rate_limit" },
        })
      )
    ).toBeNull();
  });

  it("starts the date on the window's first day only for a truncated import", () => {
    const now = new Date(2026, 11, 19, 12).getTime();
    expect(
      rereadDefaultDate(
        { reason: "truncated", itemLimit: 100, windowDays: 30 },
        now
      )
    ).toBe("2026-11-19");
    expect(rereadDefaultDate({ reason: "rate_limited" }, now)).toBeNull();
  });

  it("counts what the last run checked without change", () => {
    expect(unchangedCount(row({ counts: { unchanged: 42 } }))).toBe(42);
    expect(unchangedCount(row())).toBe(0);
    expect(unchangedCount(undefined)).toBe(0);
  });

  it("a kind's tab shows only the rows the pod stamped with that kind", () => {
    const rows = [
      { id: "a", kind: "event" },
      { id: "b", kind: "contact" },
      { id: "c", kind: null },
    ];
    expect(rowsOfKind(rows, "event").map((r) => r.id)).toEqual(["a"]);
    expect(rowsOfKind(rows, "contact").map((r) => r.id)).toEqual(["b"]);
  });
});

/**
 * Sources dogfood round 3 (19 Dec 2026): Google rate-limited a source that was
 * still bringing records in, and its chip read a red "Failed". A failure that
 * clears by itself is WAITING (neutral); one someone must act on, or ours, is
 * Failed.
 */
describe("sourceState: waiting, never Failed, while a wait clears by itself", () => {
  const failing = (remedy: SourceRemedy) =>
    row({
      phase: "failed",
      error: "provider call failed (status 429)",
      failure: { remedy },
    });

  it.each([
    ["rate_limit", "waiting", "unknown"],
    ["temporary", "waiting", "unknown"],
    ["reconnect", "failed", "down"],
    ["provider_setup", "failed", "down"],
    ["permission", "failed", "down"],
    ["choose_space", "failed", "down"],
    ["our_bug", "failed", "down"],
  ] as const)("%s → %s (%s)", (remedy, phase, tone) => {
    const s = sourceState([failing(remedy)], { rulesOffered: false });
    expect(s.phase).toBe(phase);
    expect(s.tone).toBe(tone);
    // Waiting or failed, the remedy still says what happens next.
    expect(s.failure?.remedy).toBe(remedy);
    expect(s.primary).toEqual({ kind: "remedy", failure: s.failure });
  });

  it("a permission granted since reads as a wait", () => {
    const s = sourceState(
      [
        row({
          phase: "failed",
          failure: { remedy: "permission", resolved: true },
        }),
      ],
      { rulesOffered: false }
    );
    expect(s.phase).toBe("waiting");
  });

  it("a failure someone must act on outranks a wait, whichever kind comes first", () => {
    const s = sourceState(
      [
        failing("rate_limit"),
        row({
          kind: "contact",
          phase: "failed",
          failure: { remedy: "our_bug" },
        }),
      ],
      { rulesOffered: false }
    );
    expect(s.phase).toBe("failed");
    expect(s.failure?.remedy).toBe("our_bug");
  });
});

/**
 * Sources dogfood round 3: the Threads feed said "Its last run skipped 1,148:
 * 1148 its tool’s own rules", and each row "by its tool’s own rules". A thread
 * whose own read failed (`skip_when:detail.error`) was not skipped by a rule:
 * it couldn’t be read. The count is formatted once, by the catalog.
 */
describe("skips a read failed on are named as such", () => {
  const t = createT("en", SOURCE_CATALOGS);
  const labels = new Map([["promotions", "Promotions"]]);
  const why = (reason: string) => skipWhy(reason, labels, t("trial.byMapping"));

  it("a presence test on a record's error field is unreadable; any other author's rule stays a rule", () => {
    expect(isUnreadableSkip("skip_when:detail.error")).toBe(true);
    expect(isUnreadableSkip("skip_when:error")).toBe(true);
    expect(isUnreadableSkip("skip_when:labelIds")).toBe(false);
    expect(isUnreadableSkip("skip_when:status=cancelled")).toBe(false);
    expect(isUnreadableSkip("skip_when:detail.error=gone")).toBe(false);
    expect(isUnreadableSkip("skip_when:errors")).toBe(false);
    expect(isUnreadableSkip("intake_rule:error")).toBe(false);
  });

  it("a row says it couldn’t be read, never 'by its tool’s own rules'", () => {
    expect(skipWhyWords(why("skip_when:detail.error"), t)).toBe(
      "couldn’t be read"
    );
    expect(skipWhyWords(why("skip_when:labelIds"), t)).toBe(
      "by its tool’s own rules"
    );
    expect(skipWhyWords(why("intake_rule:promotions"), t)).toBe(
      "by Promotions"
    );
  });

  it("the last run's line: one plural message, every count in the locale's number form", () => {
    expect(lastRunSkippedLine({ "skip_when:detail.error": 1148 }, why, t)).toBe(
      "Its last run skipped 1,148 items: 1,148 couldn’t be read"
    );
    expect(
      lastRunSkippedLine(
        { "intake_rule:promotions": 1, "skip_when:detail.error": 2 },
        why,
        t
      )
    ).toBe("Its last run skipped 3 items: 2 couldn’t be read, 1 by Promotions");
    expect(lastRunSkippedLine({ "intake_rule:promotions": 1 }, why, t)).toBe(
      "Its last run skipped 1 item: 1 by Promotions"
    );
    expect(lastRunSkippedLine({ "skip_when:labelIds": 0 }, why, t)).toBeNull();
    // What a person removed from the pod is said as such, never as a rule.
    expect(lastRunSkippedLine({ removed_from_pod: 1148 }, why, t)).toBe(
      "Its last run skipped 1,148 items: 1,148 left out because you removed them from the pod"
    );
    expect(skipWhyWords(why("removed_from_pod"), t)).toBe(
      "because you removed it from the pod"
    );
  });

  it("in French too, the counts agree", () => {
    const fr = createT("fr", SOURCE_CATALOGS);
    const whyFr = (reason: string) =>
      skipWhy(reason, labels, fr("trial.byMapping"));
    const line = lastRunSkippedLine(
      { "skip_when:detail.error": 1148 },
      whyFr,
      fr
    );
    expect(line).toMatch(/1\u202f148|1\u00a0148|1 148/);
    expect(line).toContain("illisibles");
  });
});

describe("replacingHref", () => {
  it("names the replaced connection on the connect step only", () => {
    expect(
      replacingHref("/sources/add?step=service&service=slack", "brk-1")
    ).toBe("/sources/add?step=service&service=slack&replaces=brk-1");
    expect(
      replacingHref("https://pod.test/admin/sources/add?step=service", "brk-1")
    ).toBe("https://pod.test/admin/sources/add?step=service&replaces=brk-1");
    expect(replacingHref("/open/capability/abc", "brk-1")).toBe(
      "/open/capability/abc"
    );
  });
});

describe("a source the person paused", () => {
  it("every running kind paused: the phase is paused, whatever the last run said", () => {
    const state = sourceState(
      [
        row({ paused: true, phase: "failed", error: "old" }),
        row({ kind: "contact", paused: true, phase: "synced" }),
      ],
      { rulesOffered: true }
    );
    expect(state.phase).toBe("paused");
    expect(state.failure).toBeNull();
    // Nothing to choose or fix while it is paused.
    expect(state.primary).toEqual({ kind: "none" });
  });

  it("a kind that is not paused keeps the source running", () => {
    const state = sourceState(
      [row({ paused: true }), row({ kind: "contact", phase: "synced" })],
      { rulesOffered: false }
    );
    expect(state.phase).toBe("synced");
  });
});

describe("what the first import left out", () => {
  const cut = { itemLimit: 200, windowDays: 90 };

  it("a list that keeps coming says the rest arrives; it never says it was left out", () => {
    expect(
      rereadInvitation(
        row({ firstImportTruncated: cut, firstImportContinues: true })
      )
    ).toEqual({ reason: "continues", itemLimit: 200 });
  });

  it("a list no later run reads again keeps the cut window", () => {
    expect(rereadInvitation(row({ firstImportTruncated: cut }))).toEqual({
      reason: "truncated",
      ...cut,
    });
  });
});

describe("the noun of a landed record", () => {
  const landed = {
    type: "entity" as const,
    id: "e-1",
    title: "Song",
    profileSlug: "track",
    workspaceId: null,
  };

  it("is the record kind's own name, never the goal the vocabulary calls track", () => {
    expect(landedNoun({ ...landed, kindName: "Track" })).toBe("Track");
  });

  it("a row with no kind name humanizes the slug: a record kind's slug is not an object noun", () => {
    expect(landedNoun(landed)).toBe("Track");
    expect(landedNoun(landed)).not.toBe("Goal");
  });
});
