/**
 * The time panel, rendered (react-dom/server; pod-admin's vitest runs in
 * node) in every state the approved preview draws: the feed with its filters
 * and counts, loading, empty (the pod's words, with the way to fill it),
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

/** The Versions section's place, drawn as a marker (its own test draws it). */
const VERSIONS = (capped: boolean) => (
  <div data-versions-slot={capped ? "capped" : "full"} />
);

const draw = (
  model: TimeModel,
  over: { filter?: TimeFilter; online?: boolean; versions?: boolean } = {}
) =>
  renderToStaticMarkup(
    <TimePanelView
      model={model}
      filter={over.filter ?? "all"}
      onFilter={() => undefined}
      online={over.online ?? true}
      now={NOW}
      versions={over.versions === false ? undefined : VERSIONS}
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

  it("the filter is ONE chip (page grammar 9), not a row of pressed buttons", () => {
    const html = draw(timeModel(full, "u-1"));
    expect(html).toContain("data-time-filter-chip");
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

  it("under All, the Versions section follows what waits on you, before the past", () => {
    const html = draw(timeModel(full, "u-1"));
    const waiting = html.indexOf(en["waiting.review"]);
    const versions = html.indexOf('data-versions-slot="capped"');
    const past = html.indexOf("Is 11 final?");
    expect(waiting).toBeGreaterThan(-1);
    expect(versions).toBeGreaterThan(waiting);
    expect(past).toBeGreaterThan(versions);
  });

  it("the Versions filter is the Versions section alone, whole", () => {
    const html = draw(timeModel(full, "u-1"), { filter: "versions" });
    expect(html).toContain('data-versions-slot="full"');
    expect(html).not.toContain("Is 11 final?");
    expect(html).not.toContain(en["waiting.review"]);
  });

  it("an empty feed beside the Versions section says so in one line", () => {
    const html = draw(timeModel(base, null));
    expect(html).toContain('data-versions-slot="capped"');
    expect(html).toContain('data-time-part="empty-feed"');
    expect(html).not.toContain('data-time-part="empty"');
  });

  it("says nothing is waiting once every source answered", () => {
    const html = draw(timeModel({ ...full, waiting: ok([]) }, "u-1"));
    expect(html).toContain(en["head.clear"]);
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

  it("empty explains why and how to fill it", () => {
    const html = draw(timeModel(base, null), { versions: false });
    expect(html).toContain('data-time-part="empty"');
    expect(html).toContain(en["empty.title"]);
    expect(html).toContain(en["empty.body"]);
  });

  it("nothing in the feed: All carries no '0' above the versions (dogfood)", () => {
    const html = draw(timeModel(base, null));
    expect(html).toContain("data-time-filter-chip");
    expect(html).not.toMatch(/All \(0\)|>0<\/span>/);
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
    const html = draw(timeModel({ ...full, waiting: ok([]) }, "u-1"));
    expect(html).toContain(fr["head.clear"]);
    expect(fr["head.clear"]).toContain("votre");
    expect(html).not.toContain(en["head.clear"]);
  });
});
