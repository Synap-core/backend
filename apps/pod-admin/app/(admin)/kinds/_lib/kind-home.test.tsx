/**
 * A kind's Home tab (concept d5b0277c §4), one state at a time: a brand-new
 * empty kind invites and explains (three ways in, what it holds, its stages);
 * a kind at work shows where they stand from the DECLARED stages (finish line,
 * ended apart, empty ones named not drawn), what is being worked and what came
 * in lately; a role shows its own stages and who moved. A failed read says so
 * with Try again, never "none".
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  recent: { isError: false, data: undefined as unknown },
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    entities: {
      adminList: {
        useQuery: () => ({ ...h.recent, refetch: () => {} }),
      },
    },
  },
}));

import { en, fr } from "./copy";
import { KindHomeTab } from "./kind-home";
import { RecordInspector } from "./kind-rail";
import type { KindCtx } from "./kind-context";
import type { KindReads } from "./kind-reads";
import { stageRows } from "../../../_lib/kind-home/model";

const OPTIONS = [
  { key: "open", label: "Open", category: "open", tone: "textSecondary" },
  { key: "fixing", label: "Fixing", category: "active", tone: "info" },
  { key: "verified", label: "Verified", category: "done", tone: "success" },
  { key: "retracted", label: "Retracted", category: "lost", tone: "error" },
  { key: "wontfix", label: "Won’t fix", category: "open", tone: "warning" },
];
const COLUMNS = [
  { key: "open", count: 23, items: [] },
  { key: "fixing", count: 5, items: [] },
  { key: "verified", count: 2, items: [] },
  { key: "retracted", count: 1, items: [] },
  { key: "wontfix", count: 0, items: [] },
];
const query = (over: object = {}) => ({
  isLoading: false,
  isError: false,
  data: undefined,
  error: null,
  refetch: () => {},
  ...over,
});

function ctx(over: Partial<KindCtx> = {}, reads: Partial<KindReads> = {}) {
  const stages = stageRows(OPTIONS, COLUMNS);
  const base: KindReads = {
    lifecycle: query({ data: { options: OPTIONS } }),
    board: query({ data: { columns: COLUMNS, total: 31 } }),
    moving: query({ data: { items: [] } }),
    none: false,
    stages,
    running: {
      records: [
        {
          entityId: "e1",
          title: "Slow import",
          profileSlug: "finding",
          work: [{ sessionId: "s1", live: true, asksYou: false }],
        },
      ],
      sessions: 1,
      live: 1,
      asksYou: 0,
    },
    ...reads,
  } as unknown as KindReads;
  const c: KindCtx = {
    slug: "finding",
    profileId: "00000000-0000-4000-8000-000000000001",
    name: "Finding",
    role: false,
    shape: "busy",
    mark: { Icon: (() => null) as never, color: "var(--x)" },
    reads: base,
    recordCount: 31,
    fields: [
      {
        slug: "title",
        label: "Title",
        type: "Text",
        required: true,
        isLifecycle: false,
      },
      {
        slug: "area",
        label: "Area",
        type: "Text",
        required: false,
        isLifecycle: false,
      },
    ],
    processes: [{ id: "p1", name: "Fix a finding", status: "active" }],
    processesRead: "ready",
    onRetryProcesses: () => {},
    openStage: () => {},
    openRecord: () => {},
    setupRequest: "Set it up",
    ...over,
  };
  return c;
}
const draw = (c: KindCtx) =>
  renderToStaticMarkup(<KindHomeTab ctx={c} />).replace(/&#x27;/g, "'");

beforeEach(() => {
  h.recent = {
    isError: false,
    data: {
      items: [
        {
          id: "r1",
          title: "Crash on save",
          status: "open",
          createdAt: new Date().toISOString(),
          workspaceName: null,
        },
      ],
      total: 1,
    },
  };
});

describe("a kind at work", () => {
  it("draws where they stand from the declared stages, the finish line, ended apart, empty ones named", () => {
    const out = draw(ctx());
    expect(out).toContain(en["stand.title"]);
    expect(out).toContain("Done when Verified");
    expect(out).toContain(en["stand.finishLine"]);
    expect(out).toContain(en["stand.ended"]);
    // An empty stage is named in one line, not drawn as a row.
    expect(out).toContain("None yet: Won’t fix.");
    // One row per stage that holds records, in lifecycle order.
    const order = ["Open", "Fixing", "Verified", "Retracted"].map((w) =>
      out.indexOf(`>${w}<`)
    );
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("names the working card from the first active stage, then what came in lately", () => {
    const out = draw(ctx());
    expect(out).toContain("Fixing now");
    expect(out).toContain("Slow import");
    expect(out).toContain(en["lately.title"]);
    expect(out).toContain("Crash on save");
    // Nothing waits on you: that card is omitted.
    expect(out).not.toContain(en["needs.title"]);
  });

  it("puts Needs you first when a record waits on the person", () => {
    const out = draw(
      ctx(
        {},
        {
          running: {
            records: [
              {
                entityId: "e2",
                title: "Confirm me",
                profileSlug: "finding",
                work: [{ sessionId: "s2", live: false, asksYou: true }],
              },
            ],
            sessions: 1,
            live: 0,
            asksYou: 1,
          },
        }
      )
    );
    expect(out.indexOf(en["needs.title"])).toBeGreaterThan(-1);
    expect(out.indexOf(en["needs.title"])).toBeLessThan(
      out.indexOf(en["stand.title"])
    );
  });

  it("a failed count says so with Try again, never zero", () => {
    const out = draw(
      ctx({}, { board: query({ isError: true }) as never, stages: null })
    );
    expect(out).toContain(en["stand.countsFailed"]);
    expect(out).not.toContain("None yet");
  });

  it("a stage whose count could not be read is said with Try again", () => {
    const stages = stageRows(OPTIONS, COLUMNS).map((s, i) =>
      i === 0 ? { ...s, count: null } : s
    );
    const out = draw(ctx({}, { stages }));
    expect(out).toContain("Couldn’t count 1 stage.");
    expect(out).toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*Try again/);
  });

  it("a kind with no declared stages says so, a fact and not a failure", () => {
    const out = draw(
      ctx(
        {},
        {
          none: true,
          stages: null,
          lifecycle: query({
            isError: true,
            error: { data: { code: "PRECONDITION_FAILED" } },
          }) as never,
        }
      )
    );
    expect(out).toContain(en["stand.noLifecycle"]);
    expect(out).not.toContain(en["section.failed"]);
  });
});

describe("a brand-new empty kind", () => {
  const empty = () => ctx({ shape: "empty", recordCount: 0, processes: [] });

  it("invites with three ways in and explains what it holds, with no records card", () => {
    const out = draw(empty());
    expect(out).toContain("Where Finding records will come from");
    expect(out).toContain(en["empty.process"]);
    expect(out).toContain(en["empty.process.none"]);
    expect(out).toContain(en["empty.bring"]);
    expect(out).toContain(en["empty.ai"]);
    expect(out).toContain("What a Finding holds");
    expect(out).toContain(en["holds.needed"]);
    expect(out).not.toContain(en["stand.title"]);
    expect(out).not.toContain(en["lately.title"]);
  });

  it("names the nearest process honestly when one works the kind", () => {
    const out = draw({
      ...empty(),
      processes: [{ id: "p9", name: "Produce Content", status: "active" }],
    });
    expect(out).toContain("The nearest one: Produce Content.");
  });
});

describe("a role", () => {
  it("shows its own stages and who moved lately, and no working card", () => {
    const out = draw(ctx({ role: true, shape: "role" }));
    expect(out).toContain(en["stand.title"]);
    expect(out).toContain(en["moved.title"]);
    expect(out).not.toContain("Fixing now");
    expect(out).not.toContain(en["lately.title"]);
  });
});

describe("the page's words", () => {
  it("English and French carry the same keys and the same placeholders", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

describe("a record opens on its own page", () => {
  // Founder, 22 Dec 2026: "Open record" opened the pod-wide entities table
  // (`/entities?focus=<id>`), not the record.
  it("the record inspector's Open record leads to the record page, not the entities list", () => {
    const out = renderToStaticMarkup(
      <RecordInspector
        ctx={ctx()}
        record={{
          id: "r1",
          title: "Crash on save",
          status: "open",
          workspaceName: null,
          createdAt: new Date().toISOString(),
        }}
        onClose={() => {}}
      />
    );
    expect(out).toContain('href="/open/entity/r1"');
    expect(out).not.toMatch(/href="\/entities/);
  });
});
