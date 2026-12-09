/**
 * The history line on an entity page, rendered (react-dom/server; pod-admin's
 * vitest runs in node) in every state the design draws (proposal 7b2f98db):
 * closed with a change waiting (the waiting chip leads, a door to its request
 * page), open (the dashed proposed frame on top, the newest acts, "Show all N
 * changes" to the narrowed History, Created last), nothing waiting (no chip),
 * just created (nothing to open), loading (the line's height kept), failed
 * (Try again) and the partial failure (only the waiting read failed). Then
 * the wiring: the line reads the object's acts and the changes TARGETING it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import type { ActivityRow } from "@synap-core/types/activity";

const h = vi.hoisted(() => ({
  acts: {} as Record<string, unknown>,
  waiting: {} as Record<string, unknown>,
  inputs: { acts: null as unknown, waiting: null as unknown },
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    activity: {
      list: {
        useQuery: (input: unknown) => {
          h.inputs.acts = input;
          return h.acts;
        },
      },
    },
    proposals: {
      list: {
        useQuery: (input: unknown) => {
          h.inputs.waiting = input;
          return h.waiting;
        },
      },
    },
  },
}));
// Undo runs a mutation; the line only decides where it sits.
vi.mock("../../receipt/decision-receipt-toast", () => ({
  UndoDecisionButton: ({ proposalId }: { proposalId: string }) => (
    <button type="button" data-undo={proposalId}>
      Undo
    </button>
  ),
}));

import { en } from "./copy";
import {
  HistoryLine,
  HistoryLineView,
  type ActsRead,
  type WaitingProposal,
  type WaitingRead,
} from "./history-line";
import { historyLineModel } from "./history-line-model";

const E = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const P_WAIT = "11111111-2222-4333-8444-555555555555";
const SHOW_ALL = `/history?entity=${E}`;
const AGENT = { kind: "agent", id: "ag-1", name: "Claude" } as const;
const ME = {
  kind: "human",
  id: "u-1",
  name: "Antoine",
  isViewer: true,
} as const;
const ago = (mins: number) =>
  new Date(Date.now() - mins * 60_000).toISOString();

function row(
  id: string,
  minsAgo: number,
  over: Partial<ActivityRow> = {}
): ActivityRow {
  return {
    id: `proposal:${id}`,
    source: "proposal",
    occurredAt: ago(minsAgo),
    actor: AGENT,
    action: "update",
    verb: "Updated",
    title: `Update company “Maison Delorme”`,
    object: { kind: "entity", id: E, name: "Maison Delorme" },
    proposalId: id,
    project: null,
    session: null,
    outcome: "succeeded",
    undo: null,
    error: null,
    ...over,
  };
}

const CREATE = row("c-1", 60 * 24 * 3, {
  action: "create",
  verb: "Created",
  title: "Create company “Maison Delorme”",
});
/** 7 acts (alternating actors, so none group) and the creation. */
const ROWS: ActivityRow[] = [
  row("p-0", 120, { undo: { proposalId: "p-0", changeCount: 1 } }),
  row("p-1", 130, { actor: ME }),
  row("p-2", 140, { outcome: "rejected" }),
  {
    ...row("p-2", 139, { outcome: "rejected" }),
    id: "decision:p-2",
    source: "decision",
    actor: ME,
    action: "reject",
  },
  row("p-3", 150, { actor: ME }),
  row("p-4", 160),
  row("p-5", 170, { actor: ME }),
  row("p-6", 180),
  CREATE,
];

const ok = (rows: ActivityRow[], complete = true): ActsRead => ({
  status: "ok",
  model: historyLineModel({ rows, complete, timeZone: "UTC" }),
});
const WAITING: WaitingProposal = {
  id: P_WAIT,
  createdAt: ago(40),
  proposalType: "update",
  targetType: "entity",
  targetId: E,
  targetName: "Maison Delorme",
  agentUserId: "ag-1",
  agentActorName: "Claude",
  sessionId: "33333333-2222-4333-8444-555555555555",
  sessionGoal: "Follow up the salon leads",
};
const waitingOk = (items: WaitingProposal[] = [WAITING]): WaitingRead => ({
  status: "ok",
  items,
  more: false,
});

const draw = (p: { acts: ActsRead; waiting?: WaitingRead; open?: boolean }) =>
  renderToStaticMarkup(
    <HistoryLineView
      acts={p.acts}
      waiting={p.waiting ?? waitingOk([])}
      open={p.open ?? false}
      onToggle={() => undefined}
      showAllHref={SHOW_ALL}
    />
  );

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.acts = {};
  h.waiting = {};
});

describe("HistoryLineView — the states the design draws", () => {
  it("closed with a change waiting: the waiting chip leads, a door to the object with the change, then the last act", () => {
    const html = draw({ acts: ok(ROWS), waiting: waitingOk() });
    const chip = html.indexOf('data-history-part="waiting"');
    const toggle = html.indexOf('data-history-part="toggle"');
    expect(chip).toBeGreaterThan(-1);
    expect(toggle).toBeGreaterThan(chip);
    // Straight to the object's page with the change named, never a round
    // trip through the request page (founder, 7 Dec 2026).
    expect(html).toContain(`href="/open/entity/${E}?change=${P_WAIT}"`);
    expect(html).not.toContain(`href="/proposal/${P_WAIT}"`);
    expect(html).toContain("1 proposed change");
    expect(html).toContain("Updated 2h ago by Claude");
    expect(html).toContain('aria-expanded="false"');
    // Closed: nothing of the timeline is drawn.
    expect(html).not.toContain("data-story-node");
    expect(html).not.toContain("rq-proposed");
  });

  it("open: the waiting change on top in the dashed frame, then the 5 newest acts, the fold, Created last", () => {
    const html = draw({ acts: ok(ROWS), waiting: waitingOk(), open: true });
    expect(html).toContain('aria-expanded="true"');
    const nodes = [...html.matchAll(/data-story-node="(\w+)"/g)].map(
      (m) => m[1]
    );
    // Now, 5 acts, the fold, Created.
    expect(nodes).toEqual([
      "now",
      "past",
      "past",
      "past",
      "past",
      "past",
      "past",
      "past",
    ]);
    const frame = html.indexOf("rq-proposed");
    expect(frame).toBeGreaterThan(-1);
    expect(frame).toBeLessThan(html.indexOf('data-history-act="on"'));
    expect(html).toContain("Review the change");
    expect(html).toContain("Follow up the salon leads");
    // The rejected act is kept, muted, with who decided it.
    expect(html).toContain('data-history-act="off"');
    expect(html).toContain("Rejected by you");
    // Undo sits on the newest applied act only.
    expect(html.match(/data-undo=/g)).toHaveLength(1);
    expect(html).toContain('data-undo="p-0"');
    // 7 acts + Created = 8; 5 shown, 2 folded, the door to the full History.
    expect(html).toContain("2 earlier changes");
    expect(html).toContain(`href="${SHOW_ALL}"`);
    expect(html).toContain("Show all 8 changes");
    const fold = html.indexOf('data-history-part="fold"');
    expect(html.lastIndexOf("company “Maison Delorme”")).toBeGreaterThan(fold);
    expect(html.slice(fold)).toContain("Created company");
  });

  it("open, a change no object page draws: its Review is a door to its request page", () => {
    const html = draw({
      acts: ok(ROWS),
      waiting: waitingOk([{ ...WAITING, targetType: "playbook" }]),
      open: true,
    });
    expect(html).toContain(`href="/proposal/${P_WAIT}"`);
  });

  it("open on a page that decides it in place: Review opens the change there, no link", () => {
    const picked: string[] = [];
    const proposed = {
      read: {
        status: "ok" as const,
        items: [WAITING],
        more: false,
        overlap: new Set<string>(),
      },
      open: false,
      shown: WAITING,
      toggle() {},
      pick: (id: string) => picked.push(id),
      close() {},
      decided() {},
      decidedChangeId: null,
      justDecidedId: null,
      historyLine: true,
    };
    const html = renderToStaticMarkup(
      <HistoryLineView
        acts={ok(ROWS)}
        waiting={waitingOk()}
        open
        onToggle={() => undefined}
        showAllHref={SHOW_ALL}
        proposed={proposed}
      />
    );
    expect(html).toContain('data-history-part="waiting-in-place"');
    expect(html).not.toContain(`href="/proposal/${P_WAIT}"`);
    expect(html).not.toContain(`?change=${P_WAIT}`);
  });

  it("an unfinished read says Show all changes without a count it does not know", () => {
    const html = draw({ acts: ok(ROWS, false), open: true });
    expect(html).toContain("Show all changes");
    expect(html).not.toContain("earlier change");
  });

  it("nothing waiting: no chip, not a '0'", () => {
    const html = draw({ acts: ok(ROWS) });
    expect(html).not.toContain('data-history-part="waiting"');
    expect(html).not.toContain("0 proposed");
    expect(html).toContain('data-history-part="toggle"');
  });

  it("just created: the line says it all and opens nothing", () => {
    const html = draw({ acts: ok([{ ...CREATE, occurredAt: ago(5) }]) });
    expect(html).toContain('data-history-part="created"');
    expect(html).toContain("Created 5m ago by Claude");
    expect(html).not.toContain("aria-expanded");
    expect(html).not.toContain("data-story-node");
  });

  it("nothing recorded: says so, never a blank", () => {
    const html = draw({ acts: ok([]) });
    expect(html).toContain(en["line.nothing"]);
    expect(html).not.toContain("aria-expanded");
  });

  it("loading keeps the line's height and draws no answer", () => {
    const html = draw({ acts: { status: "loading" } });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("h-7");
    expect(html).not.toContain("Updated");
  });

  it("a failed read says so with Try again, never as 'nothing happened'", () => {
    const html = draw({ acts: { status: "failed", retry: () => undefined } });
    expect(html).toContain('role="alert"');
    expect(html).toContain(en["line.failed"]);
    expect(html).toContain(en["line.retry"]);
    expect(html).not.toContain(en["line.nothing"]);
  });

  it("only the waiting read failed: that part alone says so, the history still opens", () => {
    const html = draw({
      acts: ok(ROWS),
      waiting: { status: "failed", retry: () => undefined },
    });
    expect(html).toContain('data-history-part="waiting-failed"');
    expect(html).toContain(en["pending.failed"]);
    expect(html).toContain('data-history-part="toggle"');
    expect(html).not.toContain('role="alert"');
  });
});

describe("HistoryLine — its two reads", () => {
  it("reads the object's acts and only the changes targeting it that wait", () => {
    h.acts = { data: { items: ROWS, nextCursor: null }, isError: false };
    h.waiting = {
      data: { items: [WAITING], pagination: { hasMore: false } },
      isError: false,
    };
    const html = renderToStaticMarkup(
      <HistoryLine subject={{ kind: "entity", id: E }} showAllHref={SHOW_ALL} />
    );
    expect(h.inputs.acts).toMatchObject({ subject: { kind: "entity", id: E } });
    expect(h.inputs.waiting).toMatchObject({ targetId: E, status: "pending" });
    expect(html).toContain("1 proposed change");
    expect(html).toContain("Updated 2h ago by Claude");
  });

  it("a failed acts read is the failed state; a failed waiting read only its part", () => {
    h.acts = { isError: true, refetch: vi.fn() };
    h.waiting = { data: { items: [], pagination: {} }, isError: false };
    expect(
      renderToStaticMarkup(
        <HistoryLine
          subject={{ kind: "entity", id: E }}
          showAllHref={SHOW_ALL}
        />
      )
    ).toContain('data-history-line="failed"');
    h.acts = { data: { items: ROWS, nextCursor: null }, isError: false };
    h.waiting = { isError: true, refetch: vi.fn() };
    expect(
      renderToStaticMarkup(
        <HistoryLine
          subject={{ kind: "entity", id: E }}
          showAllHref={SHOW_ALL}
        />
      )
    ).toContain('data-history-part="waiting-failed"');
  });

  it("while the acts read, the line is loading", () => {
    h.acts = { isError: false };
    h.waiting = { isError: false };
    expect(
      renderToStaticMarkup(
        <HistoryLine
          subject={{ kind: "entity", id: E }}
          showAllHref={SHOW_ALL}
        />
      )
    ).toContain('data-history-line="loading"');
  });
});
