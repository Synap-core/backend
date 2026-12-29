/**
 * The time panel, rendered (react-dom/server; pod-admin's vitest runs in
 * node) in every state: the versions leading, the feed with its filter,
 * loading, empty (one line),
 * failed (Try again), one source failed beside rows that answered, offline,
 * the cap with "Show all", and French ("vous"). A waiting change is a door
 * to its request page, never a second set of Approve and Refuse.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import type { ActivityRow } from "@synap-core/types/activity";

// The language comes from `users.me` through a provider; here the test sets it.
const locale = vi.hoisted(() => ({ current: "en" as "en" | "fr" }));
vi.mock("../../../../lib/i18n/locale-provider", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const i18n = await import("@synap-core/types/i18n");
  return {
    ...actual,
    useConsoleLocale: () => locale.current,
    useT: (catalogs: Parameters<typeof i18n.createT>[1]) =>
      i18n.createT(locale.current, catalogs),
  };
});
// The filter chip rewrites the address only when picked; drawn, it needs no router.
vi.mock("../../../../lib/use-replace-params", () => ({
  useReplaceParams: () => () => undefined,
}));
vi.mock("../../receipt/decision-receipt-toast", () => ({
  UndoDecisionButton: ({ proposalId }: { proposalId: string }) => (
    <button type="button" data-undo={proposalId}>
      Undo
    </button>
  ),
}));

import { en, fr } from "./copy";
import { TimePanelView } from "./time-panel-view";
import {
  timeModel,
  type Source,
  type TimeFilter,
  type TimeModel,
  type TimeSources,
} from "./time-panel-model";

const NOW = new Date();
const ago = (mins: number) =>
  new Date(NOW.getTime() - mins * 60_000).toISOString();
const AGENT = { kind: "agent", id: "ag-1", name: "Claude" } as const;
const ok = <T,>(items: T[]): Source<T> => ({ status: "ok", items });
const base: TimeSources = {
  waiting: ok([]),
  acts: ok([]),
  comments: ok([]),
};
const P_WAIT = "11111111-2222-4333-8444-555555555555";

function act(id: string, mins: number): ActivityRow {
  return {
    id: `proposal:${id}`,
    source: "proposal",
    occurredAt: ago(mins),
    actor: AGENT,
    action: "update",
    verb: "Updated",
    title: "Update document “Report”",
    object: { kind: "document", id: "d-1", name: "Report" },
    proposalId: id,
    project: null,
    session: null,
    outcome: "succeeded",
    undo: null,
    error: null,
  };
}

const full: TimeSources = {
  waiting: ok([
    {
      id: P_WAIT,
      createdAt: ago(3),
      heading: "Update the report",
      actor: { kind: "agent", name: "Claude", you: false },
      session: null,
    },
  ]),
  acts: ok([act("p-1", 90)]),
  comments: ok([
    {
      id: "c-1",
      content: "Is 11 final?",
      userId: "u-2",
      authorType: "human",
      timestamp: ago(60),
      replyCount: 2,
    },
  ]),
};

/** The version line's place, drawn as a marker (its own test draws it). */
const VERSIONS = <div data-versions-slot="" />;

const draw = (
  model: TimeModel,
  over: { filter?: TimeFilter; online?: boolean } = {}
) =>
  renderToStaticMarkup(
    <TimePanelView
      model={model}
      filter={over.filter ?? "all"}
      onFilter={() => undefined}
      online={over.online ?? true}
      now={NOW}
      versions={VERSIONS}
    />
  );

beforeEach(() => {
  locale.current = "en";
  setAmbientCatalogLocale("en");
});

describe("the time panel, in every state", () => {
  it("draws the feed: a waiting change leading as a door to its request, then the past", () => {
    const html = draw(timeModel(full, "u-1"));
    expect(html).toContain('data-time-panel="ok"');
    expect(html).toContain(en["day.waiting"]);
    expect(html).toContain(en["waiting.review"]);
    expect(html).toContain(`/proposal/${P_WAIT}`);
    expect(html).toContain("Is 11 final?");
    expect(html).toContain("data-history-act");
    // The one decision bar is the request page's: no Approve or Refuse here.
    expect(html).not.toMatch(/>Approve</);
    expect(html).not.toMatch(/>Refuse</);
  });

  it("the versions lead, in every state", () => {
    const failed = { status: "failed", retry: () => undefined } as const;
    const loading = { status: "loading" } as const;
    for (const sources of [
      full,
      base,
      { waiting: loading, acts: loading, comments: loading },
      { waiting: failed, acts: failed, comments: failed },
    ]) {
      const html = draw(timeModel(sources, "u-1"));
      expect(html.match(/data-versions-slot/g)).toHaveLength(1);
      expect(html).toMatch(
        /data-time-panel="\w+"[^>]*><div data-versions-slot/
      );
    }
  });

  it("nothing waits: nothing is said about it", () => {
    const html = draw(timeModel({ ...full, waiting: ok([]) }, "u-1"));
    expect(html).not.toContain(en["day.waiting"]);
    expect(html).not.toContain('data-time-row="waiting"');
  });

  it("an act is one short row: its doors fold into one menu", () => {
    const withSession: ActivityRow = {
      ...act("p-1", 90),
      session: { id: "s-1", title: "A very long session name" },
    };
    const html = draw(timeModel({ ...base, acts: ok([withSession]) }, "u-1"));
    expect(html).toContain("Claude");
    expect(html).toContain("data-time-row-more");
    expect(html).not.toContain("A very long session name");
    expect(html).not.toContain("Its request");
  });

  it("the filter is ONE chip, offered only when it would narrow the feed", () => {
    expect(draw(timeModel(full, "u-1"))).toContain("data-time-filter-chip");
    // Rules out "All 1" above a single row, and "All 0" above none.
    for (const sources of [base, { ...base, acts: full.acts }])
      expect(draw(timeModel(sources, "u-1"))).not.toContain(
        "data-time-filter-chip"
      );
  });

  it("nothing in the feed says so in one line", () => {
    const html = draw(timeModel(base, null));
    expect(html).toContain('data-time-part="empty"');
    expect(html).toContain(en["empty.feed"]);
  });

  it("the chip names the filter chosen", () => {
    const html = draw(timeModel(full, "u-1"), { filter: "comments" });
    expect(html).toContain(en["filter.comments"]);
  });

  it("a filter shows only its rows", () => {
    const html = draw(timeModel(full, "u-1"), { filter: "comments" });
    expect(html).toContain("Is 11 final?");
    expect(html).not.toContain(en["waiting.review"]);
    expect(html).not.toContain("data-history-act");
  });

  it("loading keeps the panel's shape and says what it waits for", () => {
    const html = draw(
      timeModel(
        {
          waiting: { status: "loading" },
          acts: { status: "loading" },
          comments: { status: "loading" },
        },
        null
      )
    );
    expect(html).toContain('data-time-panel="loading"');
    expect(html).toContain('aria-busy="true"');
  });

  it("first paint never waits for the slowest source", () => {
    const html = draw(
      timeModel({ ...full, comments: { status: "loading" } }, "u-1")
    );
    expect(html).toContain('data-time-panel="ok"');
    expect(html).toContain("data-history-act");
  });

  it("an empty filter says so in its own words, beside the others' counts", () => {
    const html = draw(timeModel({ ...base, acts: full.acts }, null), {
      filter: "comments",
    });
    expect(html).toContain(en["empty.comments"]);
  });

  it("every source failing is a failure with Try again, never an empty panel", () => {
    const failed = { status: "failed", retry: () => undefined } as const;
    const html = draw(
      timeModel({ waiting: failed, acts: failed, comments: failed }, null)
    );
    expect(html).toContain('data-time-panel="failed"');
    expect(html).toContain(en["failed.title"]);
    expect(html).toContain(en.retry);
    expect(html).not.toContain('data-time-part="empty"');
  });

  it("one source failing says only that part, with its own Try again, and keeps the rows", () => {
    const html = draw(
      timeModel(
        { ...full, acts: { status: "failed", retry: () => undefined } },
        "u-1"
      )
    );
    expect(html).toContain('data-time-source="acts"');
    expect(html).toContain(en["source.acts"]);
    expect(html).toContain("Is 11 final?");
    expect(html).not.toContain("data-history-act");
    expect(html).not.toContain('data-time-part="empty"');
  });

  it("offline says what is shown is what was loaded", () => {
    const html = draw(timeModel(full, "u-1"), { online: false });
    expect(html).toContain('data-time-part="offline"');
    expect(html).toContain(en.offline);
  });

  it("caps a long feed and offers Show all with the count", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `c-${i}`,
      content: `Comment note ${i}`,
      userId: "u-2",
      authorType: "human",
      timestamp: ago(10 + i),
      replyCount: 0,
    }));
    const html = draw(timeModel({ ...base, comments: ok(many) }, "u-1"));
    expect(html).toContain('data-time-part="show-all"');
    expect(html).toContain("Show all 12");
    expect(html).toContain("Comment note 7");
    expect(html).not.toContain("Comment note 8");
  });

  it("speaks French with vous", () => {
    locale.current = "fr";
    setAmbientCatalogLocale("fr");
    const html = draw(timeModel(full, "u-1"));
    expect(html).toContain(fr["day.waiting"]);
    expect(fr["day.waiting"]).toContain("vous");
    expect(html).not.toContain(en["day.waiting"]);
  });
});
