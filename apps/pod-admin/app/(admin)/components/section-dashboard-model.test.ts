/**
 * A section's dashboard (decision 8ec6b558): Home's rows for the section's
 * pages only, one card per page from reads that already exist, a failed read
 * never drawn as a number, and the past as one link.
 */
import { describe, expect, it } from "vitest";

import {
  navItem,
  navSection,
  sectionFor,
  type NavId,
  type NavItem,
} from "../../../lib/console-nav";
import type { DiagnoseSection } from "../home/_lib/needs-you";
import type { PodUpdatesView } from "../updates/_lib/updates-model";
import {
  buildSectionDashboard,
  CARD_READS,
  readsFor,
  type CardBody,
  type SectionReads,
} from "./section-dashboard-model";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const HOUR = 3_600_000;

function section(
  key: string,
  status: DiagnoseSection["status"] = "attention"
): DiagnoseSection {
  return { key, status, headline: `${key} headline`, detail: {} };
}

function updatesView(
  over: Partial<PodUpdatesView> & {
    outcomeStatus?: string;
    at?: string | null;
  } = {}
): PodUpdatesView {
  return {
    settings: over.settings ?? { auto: false, channel: "stable" },
    explicit: false,
    canEdit: true,
    host: { kind: "unknown" },
    cpLinked: false,
    lab: false,
    channelChosen: false,
    lastUpdate: over.lastUpdate ?? {
      kind: "recorded",
      outcome: {
        status: over.outcomeStatus ?? "succeeded",
        from: "1.0.0",
        to: "1.1.0",
        at: over.at === undefined ? "2026-12-06T10:00:00Z" : over.at,
        reason: null,
        dbRestored: false,
      },
    },
  };
}

/** Every read answered, nothing wrong: the base each test bends. */
function reads(over: Partial<SectionReads> = {}): SectionReads {
  return {
    diagnose: { state: "ready", value: [] },
    stats: {
      state: "ready",
      value: { entityCount: 4692, userCount: 3, agentCount: 7 },
    },
    backups: {
      state: "ready",
      value: { status: "ok", lastBackupAt: "2026-12-06T09:00:00Z" },
    },
    updates: { state: "ready", value: updatesView() },
    intelligence: { state: "ready", value: { connected: true, paused: false } },
    latestError: { state: "ready", value: null },
    automationsInError: { state: "ready", value: false },
    ...over,
  };
}

type Hub = "data" | "engine" | "knowhow" | "status" | "safety";
const HUBS: readonly Hub[] = ["data", "engine", "knowhow", "status", "safety"];

function pagesOf(
  id: Hub,
  role: "admin" | "member" = "admin"
): readonly NavItem[] {
  return sectionFor(navSection(id), role)?.pages ?? [];
}

/** A dashboard over any pages: the model is the section's, not its ids'. */
function dashOf(
  pages: readonly NavItem[],
  r: SectionReads = reads(),
  role: "admin" | "member" = "admin"
) {
  return buildSectionDashboard({ pages, reads: r, audience: role, now: NOW });
}

function dash(
  id: Hub,
  r: SectionReads = reads(),
  role: "admin" | "member" = "admin"
) {
  return dashOf(pagesOf(id, role), r, role);
}

/** Pages that no hub lists any more (their sections land on them). */
const items = (...ids: NavId[]) => ids.map(navItem);

function body(
  d: ReturnType<typeof dash>,
  pageId: string
): CardBody | undefined {
  return d.cards.find((c) => c.page.id === pageId)?.body;
}

describe("Needs you now: Home's rows, for this section's pages only", () => {
  const diagnose: SectionReads["diagnose"] = {
    state: "ready",
    value: [
      section("schema_contract"), // Kinds (Data)
      section("capabilities"), // Tools (its own row)
      section("resources", "degraded"), // Pod health (Status)
      section("agent_activity"), // Agents (its own row)
      section("failed_flows", "degraded"), // left for the desktop app
      section("review_backlog"), // Requests: never a section's
    ],
  };

  it("keeps the rows whose page is one of the section's", () => {
    const r = reads({ diagnose });
    expect(dash("data", r).needs.map((n) => n.key)).toEqual([
      "schema_contract",
    ]);
    expect(dash("status", r).needs.map((n) => n.key)).toEqual(["resources"]);
    // Tools and Agents are rows of their own now: no hub lists their checks.
    expect(dash("engine", r).needs).toEqual([]);
    expect(dash("knowhow", r).needs).toEqual([]);
    expect(dash("safety", r).needs).toEqual([]);
    expect(dashOf(items("tools", "agents"), r).needs.map((n) => n.key)).toEqual(
      ["capabilities", "agent_activity"]
    );
  });

  it("never shows a row that belongs to no page (desktop work, requests)", () => {
    const all = HUBS.flatMap((id) => dash(id, reads({ diagnose })).needs).map(
      (n) => n.key
    );
    expect(all).not.toContain("failed_flows");
    expect(all).not.toContain("review_backlog");
  });

  it("puts a last update that did not land under Pod updates, and only there", () => {
    const r = reads({
      updates: {
        state: "ready",
        value: updatesView({ outcomeStatus: "rolled_back" }),
      },
    });
    expect(dashOf(items("updates"), r).needs.map((n) => n.key)).toEqual([
      "pod_update",
    ]);
    for (const id of HUBS) expect(dash(id, r).needs, id).toEqual([]);
  });

  it("says the health checks failed rather than nothing needs you", () => {
    expect(
      dash("data", reads({ diagnose: { state: "failed" } })).needsRead
    ).toBe("failed");
    expect(
      dash("data", reads({ diagnose: { state: "loading" } })).needsRead
    ).toBe("loading");
    // Pod updates waits for its updates read too before it may say "nothing".
    expect(
      dashOf(items("updates"), reads({ updates: { state: "loading" } }))
        .needsRead
    ).toBe("loading");
    expect(
      dash("data", reads({ updates: { state: "loading" } })).needsRead
    ).toBe("ready");
  });
});

describe("Now: one card per page, in the sidebar's order", () => {
  it("draws the section's pages as navFor gives them, the Audit log excepted", () => {
    expect(dash("data").cards.map((c) => c.page.id)).toEqual([
      "kinds",
      "entities",
      "documents",
    ]);
    const safety = dash("safety").cards.map((c) => c.page.id);
    expect(pagesOf("safety").map((p) => p.id)).toContain("audit");
    expect(safety).toEqual(["security", "keys", "backups"]);
  });

  it("shows a measured number, even 0, from the counts read", () => {
    expect(body(dash("data"), "entities")).toEqual({
      kind: "live",
      count: 4692,
      caption: { key: "card.entities" },
      tone: "neutral",
    });
    const zero = reads({
      stats: {
        state: "ready",
        value: { entityCount: 0, userCount: 1, agentCount: 0 },
      },
    });
    expect(body(dash("data", zero), "entities")).toMatchObject({
      kind: "live",
      count: 0,
    });
  });

  it("says a failed read failed, with what to retry, never a 0", () => {
    const failed = dashOf(
      items("members", "agents"),
      reads({ stats: { state: "failed" } })
    );
    expect(body(failed, "members")).toEqual({
      kind: "failed",
      retry: ["stats"],
    });
    expect(body(failed, "agents")).toEqual({
      kind: "failed",
      retry: ["stats"],
    });
    const errors = dash("status", reads({ latestError: { state: "failed" } }));
    expect(body(errors, "errors")).toEqual({
      kind: "failed",
      retry: ["latestError"],
    });
    // An update record that exists but cannot be read is not "none".
    const unreadable = dashOf(
      items("updates"),
      reads({
        updates: {
          state: "ready",
          value: updatesView({ lastUpdate: { kind: "unreadable" } }),
        },
      })
    );
    expect(body(unreadable, "updates")).toEqual({
      kind: "failed",
      retry: ["updates"],
    });
  });

  it("waits while a read it needs is in flight", () => {
    expect(
      body(dash("data", reads({ stats: { state: "loading" } })), "entities")
    ).toEqual({ kind: "loading" });
  });

  it("keeps the description line where no cheap read exists", () => {
    const about = [
      "processes",
      "rules",
      "whoCan",
      "approvals",
      "security",
      "keys",
    ] as const;
    for (const page of about) {
      expect(body(dashOf(items(page)), page), page).toEqual({ kind: "about" });
      expect(CARD_READS[page], page).toBeUndefined();
    }
    expect(body(dash("knowhow"), "rules")).toEqual({ kind: "about" });
  });

  it("marks a page with the worst diagnose check placed on it", () => {
    const tone = (sections: DiagnoseSection[]) =>
      body(
        dash("data", reads({ diagnose: { state: "ready", value: sections } })),
        "kinds"
      );
    expect(tone([])).toEqual({ kind: "about" });
    expect(tone([section("schema_hygiene", "ok")])).toEqual({
      kind: "live",
      count: null,
      caption: { key: "card.checks.ok" },
      tone: "ok",
    });
    expect(
      tone([
        section("schema_hygiene", "attention"),
        section("schema_contract", "degraded"),
      ])
    ).toMatchObject({
      caption: { key: "card.checks.degraded" },
      tone: "degraded",
    });
  });

  it("reads each pod part's own state", () => {
    const parts = items("backups", "intelligence", "errors", "updates");
    const pod = dashOf(
      parts,
      reads({
        backups: {
          state: "ready",
          value: { status: "error", lastBackupAt: "2026-12-01T00:00:00Z" },
        },
        intelligence: {
          state: "ready",
          value: { connected: true, paused: true },
        },
        latestError: {
          state: "ready",
          value: { occurredAt: new Date(NOW - 2 * HOUR).toISOString() },
        },
      })
    );
    expect(body(pod, "backups")).toMatchObject({
      tone: "degraded",
      caption: { key: "card.backups.last" },
    });
    expect(body(pod, "intelligence")).toMatchObject({
      tone: "attention",
      caption: { key: "card.intelligence.paused" },
    });
    expect(body(pod, "errors")).toMatchObject({
      tone: "attention",
      caption: { key: "card.errors.latest" },
    });
    expect(body(pod, "updates")).toMatchObject({
      tone: "ok",
      caption: { key: "card.updates.landed" },
    });

    const calm = dashOf(
      parts,
      reads({
        backups: {
          state: "ready",
          value: { status: "never", lastBackupAt: null },
        },
        latestError: {
          state: "ready",
          value: { occurredAt: new Date(NOW - 72 * HOUR).toISOString() },
        },
        updates: { state: "ready", value: null },
      })
    );
    expect(body(calm, "backups")).toMatchObject({
      tone: "attention",
      caption: { key: "card.backups.never" },
    });
    expect(body(calm, "errors")).toMatchObject({ tone: "ok" });
    // An older pod with no updates door: nothing measured, the line only.
    expect(body(calm, "updates")).toEqual({ kind: "about" });
  });

  it("says when an automation is in error, from one row, never the list", () => {
    expect(
      body(
        dash(
          "engine",
          reads({ automationsInError: { state: "ready", value: true } })
        ),
        "automations"
      )
    ).toMatchObject({
      tone: "attention",
      caption: { key: "card.automations.error" },
    });
    expect(body(dash("engine"), "automations")).toMatchObject({
      tone: "ok",
      caption: { key: "card.automations.ok" },
    });
  });
});

describe("Coming up and Earlier", () => {
  it("lists the next update under Pod updates when updates install on their own", () => {
    const auto = reads({
      updates: {
        state: "ready",
        value: updatesView({ settings: { auto: true, channel: "fast" } }),
      },
    });
    expect(dashOf(items("updates"), auto).next).toEqual([
      expect.objectContaining({ key: "next.updates.auto", channel: "fast" }),
    ]);
    expect(dash("data", auto).next).toEqual([]);
    expect(dashOf(items("updates")).next).toEqual([]);
  });

  it("links the past once, to the Audit log", () => {
    for (const id of HUBS) {
      expect(dash(id).earlier?.id, id).toBe("audit");
    }
  });

  it("draws nothing for a viewer who may open none of the pages", () => {
    // Safety's pages are all admin pages.
    const member = dash("safety", reads(), "member");
    expect(member.cards).toEqual([]);
    expect(member.needs).toEqual([]);
    expect(member.earlier).toBeNull();
  });
});

describe("readsFor: only what the section's cards use", () => {
  it("asks diagnose for Needs you, then each card's read", () => {
    expect([...readsFor(pagesOf("data"))].sort()).toEqual([
      "diagnose",
      "stats",
    ]);
    expect([...readsFor(pagesOf("knowhow"))]).toEqual(["diagnose"]);
    expect([...readsFor(pagesOf("status"))].sort()).toEqual([
      "diagnose",
      "latestError",
    ]);
    expect([...readsFor(pagesOf("safety"))].sort()).toEqual([
      "backups",
      "diagnose",
    ]);
    expect(readsFor([]).size).toBe(0);
  });
});
