/**
 * Intake rules (Sources design be766def §2, slice S3): the person's rules per
 * connection and kind, in the mapping's condition grammar, read by the ONE
 * mapping reader and applied BEFORE the shape writer.
 *
 * SEAM: the REAL registered Google handlers (side-effect import), the REAL
 * reader and shape writers; nothing is faked but the capability door (never
 * reached here: every test maps records already read).
 *
 * `GMAIL_SUGGESTED` is the exact `suggestedRules` the nango-google manifest
 * ships for `email.thread` (app-bases), so the rules that apply by default are
 * proven against Gmail's real record shape (a `gmail_list_threads` item:
 * messages[].labelIds and messages[].headers).
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: vi.fn(),
}));

import "./google-sync-kinds.js";
import {
  getSyncKinds,
  SyncReadError,
  type SyncKindContext,
  type SyncKindHandler,
} from "./sync-kind-registry.js";
import {
  conditionHolds,
  intakeRulesSchema,
  readKindMapping,
  readSuggestedRules,
  skippingRule,
  syncKindMappingSchema,
  wildcardMatches,
  type IntakeRule,
  type SyncKindMapping,
} from "./sync-mapping.js";
import { GOOGLE_THREAD_MAPPING } from "./google-sync-mappings.js";
import { trialIntake } from "./declared-sync-kind.js";

const GMAIL_SUGGESTED = {
  promotions: {
    label: "Promotions",
    description: "Mail Gmail files under Promotions",
    when: [
      { any: "messages", path: "labelIds", contains: "CATEGORY_PROMOTIONS" },
    ],
  },
  social: {
    label: "Social",
    description: "Mail Gmail files under Social",
    when: [{ any: "messages", path: "labelIds", contains: "CATEGORY_SOCIAL" }],
  },
  updates: {
    label: "Updates",
    description:
      "Mail Gmail files under Updates: receipts, statements, notifications",
    when: [{ any: "messages", path: "labelIds", contains: "CATEGORY_UPDATES" }],
  },
  forums: {
    label: "Forums",
    description: "Mail Gmail files under Forums: mailing lists and groups",
    when: [{ any: "messages", path: "labelIds", contains: "CATEGORY_FORUMS" }],
  },
  newsletters: {
    label: "Newsletters",
    description: "Mail with an unsubscribe link",
    when: [{ any: "messages", path: "headers[name=List-Unsubscribe].value" }],
  },
  "automated-senders": {
    label: "Automated senders",
    description: "Mail from no-reply and notification addresses",
    when: [
      {
        any: "messages",
        path: "headers[name=From].value",
        matches: [
          "*no-reply@*",
          "*noreply@*",
          "*do-not-reply@*",
          "*donotreply@*",
          "*notifications@*",
          "*notification@*",
          "*mailer-daemon@*",
        ],
      },
    ],
  },
};

const THREAD_MAPPING = syncKindMappingSchema.parse(
  GOOGLE_THREAD_MAPPING
) as SyncKindMapping;

/** A thread the owner wrote in (a SENT message), so the writer keeps its people. */
function thread(
  id: string,
  opts: { labels?: string[]; from?: string; extraHeaders?: object[] } = {}
) {
  return {
    id,
    messages: [
      {
        id: `${id}-in`,
        internalDate: "1784000000000",
        labelIds: ["INBOX", ...(opts.labels ?? [])],
        headers: [
          { name: "From", value: opts.from ?? "Ana Lima <ana@acme-corp.io>" },
          { name: "To", value: "me@perso.me" },
          ...(opts.extraHeaders ?? []),
        ],
      },
      {
        id: `${id}-out`,
        internalDate: "1784000500000",
        labelIds: ["SENT"],
        headers: [
          { name: "From", value: "me@perso.me" },
          { name: "To", value: opts.from ?? "ana@acme-corp.io" },
        ],
      },
    ],
  };
}

const PROMO = thread("t-promo", {
  labels: ["CATEGORY_PROMOTIONS"],
  from: "Deals <deals@shop.example>",
});
const NEWSLETTER = thread("t-news", {
  from: "Weekly <hello@letters.example>",
  extraHeaders: [
    { name: "List-Unsubscribe", value: "<mailto:u@letters.example>" },
  ],
});
const NOTIFICATION = thread("t-notif", {
  from: "GitHub <notifications@github.com>",
});
const PLAIN = thread("t-plain");

function accepted(...keys: (keyof typeof GMAIL_SUGGESTED)[]): IntakeRule[] {
  return keys.map((key) => ({ key, ...GMAIL_SUGGESTED[key] })) as IntakeRule[];
}

function threadHandler(): SyncKindHandler {
  const found = getSyncKinds("google").find((x) => x.kind === "email.thread");
  if (!found) throw new Error("no google email.thread handler");
  return found;
}

/** A context whose tool row holds `kindEntry` and whose connection holds `intake`. */
function ctxWith(
  kindEntry: Record<string, unknown>,
  intake?: unknown
): SyncKindContext {
  return {
    provider: "google",
    kind: "email.thread",
    owner: "owner-1",
    workspaceId: null,
    connectionId: "conn-1",
    kindConfig: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
    toolId: "tool-1",
    toolMetadata: { sync: { kinds: { "email.thread": kindEntry } } },
    ...(intake !== undefined ? { connectionSync: { state: {}, intake } } : {}),
  };
}

const emailsOf = (g: { entities: { profileSlug: string; ref: string }[] }) =>
  g.entities
    .filter((e) => e.profileSlug === "person")
    .map((e) => e.ref)
    .sort();

// ── The grammar ─────────────────────────────────────────────────────────────────

describe("the condition grammar", () => {
  it("matches a whole value with `*` wildcards, case-insensitively", () => {
    expect(wildcardMatches("*no-reply@*", "Shop <No-Reply@shop.io>")).toBe(
      true
    );
    expect(wildcardMatches("no-reply@*", "Shop <no-reply@shop.io>")).toBe(
      false
    );
    expect(wildcardMatches("*@github.com", "notifications@github.com")).toBe(
      true
    );
    expect(
      wildcardMatches("*@github.com", "notifications@github.com.evil")
    ).toBe(false);
    expect(wildcardMatches("a*b*c", "aXXbYYc")).toBe(true);
    expect(wildcardMatches("a*b*c", "aXXbYY")).toBe(false);
    expect(wildcardMatches("*", "")).toBe(true);
  });

  it("`any` holds when one element of the list holds", () => {
    const c = {
      any: "messages",
      path: "labelIds",
      contains: "CATEGORY_SOCIAL",
    };
    expect(
      conditionHolds(thread("a", { labels: ["CATEGORY_SOCIAL"] }), c)
    ).toBe(true);
    expect(conditionHolds(PLAIN, c)).toBe(false);
    expect(conditionHolds({ id: "no-messages" }, c)).toBe(false);
  });

  it("`matches` takes one pattern or several, and only on a string", () => {
    expect(
      conditionHolds(
        { f: "x@noreply.io" },
        { path: "f", matches: "*@noreply.io" }
      )
    ).toBe(true);
    expect(
      conditionHolds(
        { f: "x@b.io" },
        { path: "f", matches: ["*@a.io", "*@b.io"] }
      )
    ).toBe(true);
    expect(conditionHolds({ f: ["x@b.io"] }, { path: "f", matches: "*" })).toBe(
      false
    );
  });

  it("refuses a condition that tests two things at once", () => {
    const parsed = intakeRulesSchema.safeParse({
      exclude: [
        {
          key: "two",
          label: "Two",
          when: [{ path: "a", equals: "x", contains: "y" }],
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });

  it("refuses two rules with one key, and a key that is not a slug", () => {
    const rule = { key: "dup", label: "Dup", when: [{ path: "a" }] };
    expect(intakeRulesSchema.safeParse({ exclude: [rule, rule] }).success).toBe(
      false
    );
    expect(
      intakeRulesSchema.safeParse({ exclude: [{ ...rule, key: "Not A Slug" }] })
        .success
    ).toBe(false);
  });
});

// ── Gmail's suggested rules on Gmail's record shape ─────────────────────────────

describe("Gmail's suggested rules", () => {
  it("are valid, and are offered in declaration order", () => {
    const read = readSuggestedRules(
      {
        sync: {
          kinds: { "email.thread": { suggestedRules: GMAIL_SUGGESTED } },
        },
      },
      "email.thread"
    );
    expect(read.status).toBe("ok");
    expect(read.status === "ok" && read.rules.map((r) => r.key)).toEqual([
      "promotions",
      "social",
      "updates",
      "forums",
      "newsletters",
      "automated-senders",
    ]);
  });

  it("each skips the mail it names and nothing else", () => {
    const rules = accepted("promotions", "newsletters", "automated-senders");
    expect(skippingRule(rules, PROMO)?.key).toBe("promotions");
    expect(skippingRule(rules, NEWSLETTER)?.key).toBe("newsletters");
    expect(skippingRule(rules, NOTIFICATION)?.key).toBe("automated-senders");
    expect(skippingRule(rules, PLAIN)).toBeUndefined();
  });

  it("are found under the kind's old key, as the reader finds them", () => {
    const meta = {
      sync: { kinds: { mail: { suggestedRules: GMAIL_SUGGESTED } } },
    };
    const offered = readSuggestedRules(meta, "email.thread");
    expect(offered.status === "ok" && offered.rules.length).toBe(6);
    const read = readKindMapping("google", "email.thread", meta);
    expect(read.status === "built-in" && read.exclude.length).toBe(6);
  });

  it("an invalid suggestion fails the offer, never half-reads it", () => {
    const read = readSuggestedRules(
      {
        sync: {
          kinds: {
            "email.thread": { suggestedRules: { bad: { label: "x" } } },
          },
        },
      },
      "email.thread"
    );
    expect(read.status).toBe("invalid");
  });

  it("apply until the person saves rules: a connection with none skips what they name", () => {
    const { graph, skipped } = threadHandler().mapItems(
      [PROMO, PLAIN],
      ctxWith({ suggestedRules: GMAIL_SUGGESTED })
    );
    expect(skipped).toBe(1);
    expect(emailsOf(graph)).toEqual(["person:ana@acme-corp.io"]);
  });

  it("a saved list replaces them, even an empty one (every suggestion turned off)", () => {
    const off = threadHandler().mapItems(
      [PROMO, PLAIN],
      ctxWith({ suggestedRules: GMAIL_SUGGESTED }, { exclude: [] })
    );
    expect(off.skipped).toBe(0);
    const some = threadHandler().mapItems(
      [PROMO, NEWSLETTER, PLAIN],
      ctxWith(
        { suggestedRules: GMAIL_SUGGESTED },
        { exclude: accepted("newsletters") }
      )
    );
    expect(some.skipped).toBe(1);
    expect(emailsOf(some.graph)).toContain("person:deals@shop.example");
  });

  it("a record holding only the chosen space is not a choice of rules", () => {
    const read = readKindMapping(
      "google",
      "email.thread",
      {
        sync: {
          kinds: { "email.thread": { suggestedRules: GMAIL_SUGGESTED } },
        },
      },
      { space: "11111111-1111-4111-8111-111111111111" }
    );
    expect(
      read.status === "built-in" && read.exclude.map((r) => r.key)
    ).toEqual(Object.keys(GMAIL_SUGGESTED));
  });

  it("suggestions that do not validate apply none and never fail the kind", () => {
    const read = readKindMapping("google", "email.thread", {
      sync: {
        kinds: { "email.thread": { suggestedRules: { bad: { label: "x" } } } },
      },
    });
    expect(read.status).toBe("built-in");
    expect(read.status === "built-in" && read.exclude).toEqual([]);
  });
});

// ── The reader ──────────────────────────────────────────────────────────────────

describe("readKindMapping reads the connection's rules with the mapping", () => {
  const rules = { exclude: accepted("promotions") };
  // The tool row holds config only; the rules come from the connection's own
  // record (`connection_sync_state`), never from the row.
  const metadata = { sync: { kinds: { "email.thread": { enabled: true } } } };

  it("applies the stored rules it is given, and none when given none", () => {
    const mine = readKindMapping("google", "email.thread", metadata, rules);
    expect(
      mine.status === "built-in" && mine.exclude.map((r) => r.key)
    ).toEqual(["promotions"]);
    const none = readKindMapping("google", "email.thread", metadata);
    expect(none.status === "built-in" && none.exclude).toEqual([]);
  });

  it("never reads rules off the tool row (a row written before 0547 carries no rule)", () => {
    const legacy = {
      sync: { kinds: { "email.thread": { intake: { "conn-1": rules } } } },
    };
    const read = readKindMapping("google", "email.thread", legacy);
    expect(read.status === "built-in" && read.exclude).toEqual([]);
  });

  it("stored rules that do not validate fail the kind, never run without them", () => {
    const read = readKindMapping("google", "email.thread", metadata, {
      exclude: [{ key: "x", label: "X", when: [] }],
    });
    expect(read).toMatchObject({
      status: "invalid",
      verb: "gmail_list_threads",
    });
    expect(() =>
      threadHandler().mapItems(
        [PLAIN],
        ctxWith({}, { exclude: [{ key: "x" }] })
      )
    ).toThrow(SyncReadError);
  });
});

// ── Before the write ────────────────────────────────────────────────────────────

describe("rules act before the shape writer", () => {
  it("a skipped record writes nothing and is counted under its rule", () => {
    const { graph, skipped, skippedByRule } = threadHandler().mapItems(
      [PROMO, NEWSLETTER, NOTIFICATION, PLAIN],
      ctxWith({}, { exclude: accepted("promotions", "newsletters") })
    );
    // The notification thread is not skipped by a rule (not accepted): it
    // lands as its own record, but its automated sender is dropped by the
    // writer's own rule and the owner's address never counts: only Ana comes
    // in, from the plain thread.
    expect(emailsOf(graph)).toEqual(["person:ana@acme-corp.io"]);
    expect(graph.entities.some((e) => e.ref.includes("shop.example"))).toBe(
      false
    );
    expect(graph.entities.some((e) => e.ref.includes("letters.example"))).toBe(
      false
    );
    // A skipped thread is not even a record.
    expect(graph.records?.map((r) => r.externalId)).toEqual([
      "t-notif",
      "t-plain",
    ]);
    expect(skipped).toBe(2);
    expect(skippedByRule).toEqual({ promotions: 1, newsletters: 1 });
  });

  it("the mapping's own skip comes first: a record it drops is never a rule's", () => {
    const failedDetail = { ...PROMO, error: "detail read failed" };
    const { skipped, skippedByRule } = threadHandler().mapItems(
      [failedDetail],
      ctxWith({}, { exclude: accepted("promotions") })
    );
    expect(skipped).toBe(1);
    expect(skippedByRule).toBeUndefined();
  });

  it("the first rule that holds takes the count", () => {
    const both = thread("t-both", {
      labels: ["CATEGORY_UPDATES"],
      from: "Bot <noreply@svc.example>",
    });
    const { skippedByRule } = threadHandler().mapItems(
      [both],
      ctxWith({}, { exclude: accepted("automated-senders", "updates") })
    );
    expect(skippedByRule).toEqual({ "automated-senders": 1 });
  });
});

// ── The dry run ─────────────────────────────────────────────────────────────────

describe("trialIntake: what would come in, through the same order", () => {
  it("counts per rule, per mapping skip and what comes in, record by record", () => {
    const trial = trialIntake(
      THREAD_MAPPING,
      [PROMO, NEWSLETTER, PLAIN, { id: "t-err", error: "x" }],
      "google",
      accepted("promotions", "newsletters", "forums")
    );
    expect(trial).toEqual({
      read: 4,
      comeIn: 1,
      skippedByMapping: 1,
      skippedByRule: { promotions: 1, newsletters: 1, forums: 0 },
      items: [
        { externalId: "t-promo", outcome: "rule", ruleKey: "promotions" },
        { externalId: "t-news", outcome: "rule", ruleKey: "newsletters" },
        { externalId: "t-plain", outcome: "in" },
        { externalId: "t-err", outcome: "mapping" },
      ],
    });
  });
});
