import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { describe, expect, it } from "vitest";

import {
  buildNeedsYou,
  formatAgeHours,
  homeSections,
  NEEDS_YOU_CAP,
  statusLine,
  type DiagnoseSection,
} from "./needs-you";

function section(
  key: string,
  status: DiagnoseSection["status"],
  detail: Record<string, unknown> = {},
  headline = `${key} headline`
): DiagnoseSection {
  return { key, status, headline, detail };
}

const backlog = section("review_backlog", "attention", {
  pending: 15,
  oldestAgeHours: 100,
  mineOutsideLens: 0,
  oldestAgeHoursIncludingOutsideLens: 200,
});

describe("buildNeedsYou ranking", () => {
  it("puts degraded before attention, then orders by section importance", () => {
    const { rows } = buildNeedsYou({
      sections: [
        section("schema_contract", "attention"),
        section("stuck_runs", "degraded", { count: 2, thresholdHours: 24 }),
        backlog,
        section("failed_flows", "degraded", { failingFlows: 1, flows: [] }),
        section("capabilities", "attention", {
          verbsAwaitingEnable: 13,
          capabilitiesAwaitingEnable: 3,
        }),
      ],
    });
    expect(rows.map((r) => r.key)).toEqual([
      "failed_flows",
      "stuck_runs",
      "review_backlog",
      "capabilities",
      "schema_contract",
    ]);
  });

  it("folds failing sync peers in by severity", () => {
    const { rows } = buildNeedsYou({
      sections: [backlog],
      syncErrors: [{ id: "peer-1", label: "Laptop", error: "timeout" }],
    });
    expect(rows.map((r) => [r.key, r.tone])).toEqual([
      ["sync_error", "degraded"],
      ["review_backlog", "attention"],
    ]);
  });

  it("caps the list and counts what it hid", () => {
    const keys = [
      "review_backlog",
      "capabilities",
      "failed_flows",
      "stuck_runs",
      "agent_activity",
      "duplicate_proposals",
      "review_queue",
      "schema_hygiene",
      "schema_contract",
    ];
    const result = buildNeedsYou({
      sections: keys.map((k) => section(k, "attention")),
    });
    expect(result.rows).toHaveLength(NEEDS_YOU_CAP);
    expect(result.hiddenCount).toBe(keys.length - NEEDS_YOU_CAP);
    expect(result.hiddenRows.map((r) => r.key)).toEqual(
      keys.slice(NEEDS_YOU_CAP)
    );
    expect(result.rows.at(-1)?.key).not.toBe("schema_contract");
  });
});

describe("buildNeedsYou ok-collapse", () => {
  it("keeps ok sections out of the rows and lists them as passing", () => {
    const result = buildNeedsYou({
      sections: [
        section("stuck_runs", "ok", {}, "No stuck runs"),
        section("failed_flows", "ok", {}, "No flow failed in the last 7 days"),
        backlog,
      ],
    });
    expect(result.rows.map((r) => r.key)).toEqual(["review_backlog"]);
    // Our line for a check that passes, never the server's sentence.
    expect(result.passing).toEqual([
      { key: "stuck_runs", headline: "No run is stuck" },
      { key: "failed_flows", headline: "Nothing failed recently" },
    ]);
  });

  it("says all good when nothing needs the owner", () => {
    const result = buildNeedsYou({
      sections: [section("stuck_runs", "ok")],
    });
    expect(statusLine("ok", result)).toEqual({
      tone: "ok",
      sentence: "All good — nothing needs you right now.",
    });
  });

  it("counts hidden rows in the status line and lets an alert raise the tone", () => {
    const result = buildNeedsYou({
      sections: [section("stuck_runs", "ok")],
      syncErrors: [{ id: "p", label: "Peer", error: "boom" }],
    });
    expect(statusLine("ok", result)).toEqual({
      tone: "degraded",
      sentence: "1 thing needs you.",
    });
  });
});

describe("buildNeedsYou unknown and malformed sections", () => {
  it("says an unknown key in one plain line, the server's words behind Details", () => {
    const { rows } = buildNeedsYou({
      sections: [section("brand_new_check", "degraded", {}, "Something new")],
    });
    expect(rows).toEqual([
      {
        key: "brand_new_check",
        tone: "degraded",
        headline: "A check needs a look",
        details: "Something new",
        action: { kind: "none" },
        items: [],
      },
    ]);
  });

  it("ranks an unknown key after every known one of the same severity", () => {
    const { rows } = buildNeedsYou({
      sections: [
        section("brand_new_check", "attention"),
        section("schema_contract", "attention"),
      ],
    });
    expect(rows.map((r) => r.key)).toEqual([
      "schema_contract",
      "brand_new_check",
    ]);
  });

  it("falls back to the plain line, linked to the section's page, when its detail drifted", () => {
    const { rows } = buildNeedsYou({
      sections: [
        section("review_backlog", "attention", { pending: "15" }, "15 pending"),
      ],
    });
    expect(rows[0]).toMatchObject({
      headline: "A check needs a look",
      details: "15 pending",
      action: {
        kind: "link",
        label: "Open requests",
        exit: { href: "/review" },
      },
    });
  });

  it("links a placed section with no row builder to its page", () => {
    const [row] = buildNeedsYou({
      sections: [
        section("quality_by_prompt_version", "attention", {}, "Quality dipped"),
      ],
    }).rows;
    expect(row.headline).toBe("A check needs a look");
    expect(row.details).toBe("Quality dipped");
    expect(row.action).toEqual({
      kind: "link",
      // The page's name mid-sentence, its acronym kept.
      label: "Open AI providers",
      exit: { href: "/intelligence" },
    });
  });
});

describe("the pod's resources (plan P3, G10)", () => {
  // Catches: a host running out ranked under routine findings, or its row
  // leading nowhere (the alert names a page that does not own it).
  it("ranks first in its severity and opens Pod health", () => {
    const rows = buildNeedsYou({
      sections: [
        section("failed_flows", "degraded", { count: 2, flows: [] }),
        section(
          "resources",
          "degraded",
          {
            available: true,
            level: "critical",
            alerts: [{ metric: "disk:data", level: "critical" }],
          },
          "the pod's own English sentence"
        ),
      ],
    }).rows;
    expect(rows[0].key).toBe("resources");
    expect(rows[0].headline).toBe("Your pod’s disk is nearly full");
    expect(rows[0].action).toEqual({
      kind: "link",
      label: "Open pod health",
      exit: { href: "/health" },
    });
  });

  it("says each alert in the person's language, a new metric plainly", () => {
    setAmbientCatalogLocale("fr");
    try {
      const [row] = buildNeedsYou({
        sections: [
          section("resources", "degraded", {
            available: true,
            alerts: [
              { metric: "disk:data", level: "critical" },
              { metric: "somethingNew", level: "warning" },
            ],
          }),
        ],
      }).rows;
      expect(row.headline).toBe(
        "Le disque de votre pod est presque plein; Une ressource de votre pod est élevée"
      );
      expect(row.action).toMatchObject({ label: "Ouvrir santé du pod" });
    } finally {
      setAmbientCatalogLocale("en");
    }
  });

  it("never reaches a member, who cannot open Pod health", () => {
    const rows = buildNeedsYou({
      sections: [section("resources", "attention")],
      audience: "member",
    }).rows;
    expect(rows).toEqual([]);
  });
});

describe("no operator sentence on the face", () => {
  const raw = "3 slug(s) held by more than one active profile row";

  it("says a record-type finding plainly, the server's words behind Details", () => {
    const [row] = buildNeedsYou({
      sections: [section("schema_contract", "attention", {}, raw)],
    }).rows;
    expect(row.headline).toBe("Some built-in record types need a look");
    expect(row.secondary).toBeUndefined();
    expect(row.details).toBe(raw);
  });

  it("keeps a console error digest off the face", () => {
    const [row] = buildNeedsYou({
      sections: [
        section(
          "resources",
          "attention",
          { available: true, alerts: [], consoleRenderErrors: {} },
          "The console is failing page renders, last error digest 3f9a1c2e"
        ),
      ],
    }).rows;
    expect(row.headline).toBe("Some pages of this console are failing to show");
    expect(row.details).toContain("3f9a1c2e");
  });
});

describe("buildNeedsYou link building", () => {
  it("sends the review backlog to Review with a plain headline", () => {
    const [row] = buildNeedsYou({ sections: [backlog] }).rows;
    expect(row.headline).toBe("15 changes waiting for review · oldest 8 days");
    expect(row.action).toEqual({
      kind: "link",
      label: "Review",
      exit: { href: "/review" },
    });
  });

  it("counts tools not turned on and sends them to Marketplace → Tools (D5)", () => {
    const [row] = buildNeedsYou({
      sections: [
        section("capabilities", "attention", {
          verbsAwaitingEnable: 4,
          capabilitiesAwaitingEnable: 1,
        }),
      ],
    }).rows;
    expect(row.headline).toBe("4 installed tools are off");
    expect(row.secondary).toBe("Nothing can use them until you turn them on.");
    expect(row.action).toEqual({
      kind: "link",
      label: "Turn on in Tools",
      exit: { href: "/tools?type=capabilities" },
    });
  });

  it("keeps an older pod's container count behind Details", () => {
    const [row] = buildNeedsYou({
      sections: [
        section(
          "capabilities",
          "attention",
          { enabled: 3, unapproved: 13 },
          "3 capability(ies) approved, 13 awaiting approval"
        ),
      ],
    }).rows;
    expect(row.headline).toBe("A check needs a look");
    expect(row.details).toBe(
      "3 capability(ies) approved, 13 awaiting approval"
    );
  });

  it("names the worst failing flow, and lists each with its own page here", () => {
    const [row] = buildNeedsYou({
      sections: [
        section("failed_flows", "degraded", {
          failingFlows: 2,
          failedTotal: 11,
          windowDays: 7,
          flows: [
            { flowName: "CRM Hygiene", failedCount: 1, flowType: "playbook" },
            {
              flowName: "AI Dev Session",
              failedCount: 10,
              hasRunning: false,
              flowType: "playbook",
              flowId: "pb-1",
            },
          ],
        }),
      ],
    }).rows;
    expect(row.headline).toBe("2 flows failing in the last 7 days");
    // Pod admin handles what needs you (founder, 7 Dec 2026): the row opens
    // in place, each failing flow a door to its own page here.
    expect(row.action).toEqual({ kind: "expand", label: "Show flows" });
    expect(
      row.items.map((i) => [i.label, i.meta, i.exit?.href ?? null])
    ).toEqual([
      ["CRM Hygiene", "failed 1 time", null],
      ["AI Dev Session", "failed 10 times", "/open/playbook/pb-1"],
    ]);
    expect(row.items.every((i) => !i.exit || i.exit.href.startsWith("/"))).toBe(
      true
    );
  });

  it("sends nobody to another app when a moved section's detail drifted", () => {
    // `failed_flows` with no `failingFlows` falls back to the plain line,
    // and no page here names its flows: no link, rather than another app.
    const [row] = buildNeedsYou({
      sections: [section("failed_flows", "degraded", {}, "Flows are failing")],
    }).rows;
    expect(row.headline).toBe("A check needs a look");
    expect(row.details).toBe("Flows are failing");
    expect(row.action).toEqual({ kind: "none" });
  });

  it("falls back to the failed-run total when no flow is named", () => {
    const [row] = buildNeedsYou({
      sections: [
        section("failed_flows", "degraded", {
          failingFlows: 1,
          failedTotal: 3,
          flows: [],
        }),
      ],
    }).rows;
    expect(row.secondary).toBe("3 failed runs");
  });

  it("lists stuck runs, each opening its own run page here, naming the oldest", () => {
    const [row] = buildNeedsYou({
      sections: [
        section("stuck_runs", "degraded", {
          count: 1,
          thresholdHours: 24,
          oldest: [
            { id: "r1", flowType: "playbook", flowName: "Sync", ageHours: 30 },
          ],
          idleCount: 1,
          idlest: [
            { id: "r2", flowName: "Import", ageHours: 1, idleMinutes: 42 },
          ],
        }),
      ],
    }).rows;
    expect(row.headline).toBe("1 run still going after 24h, 1 more idle");
    expect(row.secondary).toBe("Oldest: “Sync”, 30h");
    expect(row.action).toEqual({ kind: "expand", label: "Show runs" });
    // A run is addressed by id AND flow type; one with no valid flow type is
    // named, not linked.
    expect(
      row.items.map((i) => [i.label, i.meta, i.exit?.href ?? null])
    ).toEqual([
      ["Sync", "running 30h", "/open/run/r1?flowType=playbook"],
      ["Import", "idle 42 min", null],
    ]);
  });

  it("sends agents at their proposal cap to Agents", () => {
    const [row] = buildNeedsYou({
      sections: [
        section("agent_activity", "attention", { overCap: [{}], nearCap: [] }),
      ],
    }).rows;
    expect(row.action.kind === "link" && row.action.exit.href).toBe("/agents");
  });

  it("links tidy-up items to the page that owns each", () => {
    const [row] = buildNeedsYou({
      sections: [
        section("schema_hygiene", "attention", {
          zeroEntityKinds: [{ profileId: "pr-1", displayName: "Recipe" }],
          neverRunAutomations: [{ id: "au-1", name: "Nightly digest" }],
        }),
      ],
    }).rows;
    expect(row.action).toEqual({ kind: "expand", label: "Show items" });
    expect(row.items.map((i) => i.exit?.href)).toEqual([
      "/kinds?focus=pr-1",
      "/automations?filter=never-ran&focus=au-1",
    ]);
  });

  it("sends a schema-contract drift to Kinds", () => {
    const [row] = buildNeedsYou({
      sections: [section("schema_contract", "attention")],
    }).rows;
    expect(row.action.kind === "link" && row.action.exit.href).toBe("/kinds");
  });

  it("tunes the approve-rate finding's rules here, in Settings › How I review", () => {
    const [row] = buildNeedsYou({
      sections: [section("review_queue", "attention")],
    }).rows;
    expect(row.action).toEqual({
      kind: "link",
      label: "Tune rules",
      exit: { href: "/settings/review" },
    });
  });

  it("no row or item of Needs you opens another app (founder, 7 Dec 2026)", () => {
    const keys = [
      "resources",
      "review_backlog",
      "capabilities",
      "failed_flows",
      "stuck_runs",
      "agent_activity",
      "duplicate_proposals",
      "review_queue",
      "quality_by_prompt_version",
      "schema_hygiene",
      "schema_contract",
      "some_future_section",
    ];
    const { rows, hiddenRows } = buildNeedsYou({
      sections: keys.map((k) =>
        section(k, "degraded", {
          pending: 1,
          verbsAwaitingEnable: 1,
          failingFlows: 1,
          flows: [
            {
              flowName: "F",
              failedCount: 1,
              flowType: "automation",
              flowId: "a1",
            },
          ],
          count: 1,
          oldest: [
            { id: "r1", flowType: "automation", flowName: "R", ageHours: 30 },
          ],
          overCap: [{}],
          clusters: [{}],
          zeroEntityKinds: [{ profileId: "p1", displayName: "K" }],
        })
      ),
      syncErrors: [{ id: "peer", label: "Laptop", error: "x" }],
      updateIssue: null,
    });
    const exits = [...rows, ...hiddenRows].flatMap((r) => [
      ...(r.action.kind === "link" ? [r.action.exit] : []),
      ...r.items.flatMap((i) => (i.exit ? [i.exit] : [])),
    ]);
    expect(exits.length).toBeGreaterThan(5);
    expect(exits.filter((e) => !e.href.startsWith("/"))).toEqual([]);
    for (const r of [...rows, ...hiddenRows]) {
      if (r.action.kind === "link") {
        expect(r.action.label).not.toMatch(/desktop app|Relay|Synap app/);
      }
    }
  });

  it("lets failing peers expand in place", () => {
    const [sync] = buildNeedsYou({
      sections: [],
      syncErrors: [
        { id: "peer/1", label: "Laptop", error: "The peer did not answer." },
      ],
    }).rows;
    expect(sync.action).toEqual({ kind: "expand", label: "Show pods" });
    expect(sync.items).toEqual([
      { id: "peer/1", label: "Laptop", meta: "The peer did not answer." },
    ]);
  });
});

describe("buildNeedsYou for a member (D8)", () => {
  const sections = [
    backlog,
    section("failed_flows", "degraded", { failingFlows: 1, flows: [] }),
    section("capabilities", "attention", { verbsAwaitingEnable: 2 }),
    section("review_queue", "attention"),
    section("brand_new_check", "attention", {}, "Something new"),
    section("stuck_runs", "ok", {}, "No stuck runs"),
    section("duplicate_proposals", "ok", {}, "No duplicates"),
  ];

  it("keeps only rows a member can open and act on, plus unplaced keys", () => {
    const result = buildNeedsYou({ sections, audience: "member" });
    // `failed_flows` leads to an admin page. `capabilities` ("Turn on in
    // Tools") and `review_queue` ("Tune rules") lead to pages a member may
    // open but asks for acts only an admin makes: dead ends, dropped
    // (founder, 15 Dec 2026, managed pods U5).
    expect(result.rows.map((r) => r.key)).toEqual([
      "review_backlog",
      "brand_new_check",
    ]);
    expect(result.passing.map((p) => p.key)).toEqual(["duplicate_proposals"]);
  });

  it("shows an admin every row", () => {
    expect(buildNeedsYou({ sections }).rows).toHaveLength(5);
  });
});

describe("a last update that did not land", () => {
  const rolledBack = {
    kind: "stale" as const,
    headline: "The last update was rolled back",
    secondary: "The new version didn't pass its health check.",
  };

  it("adds one row to Updates, below the diagnose faults", () => {
    const { rows } = buildNeedsYou({
      sections: [backlog],
      updateIssue: rolledBack,
    });
    expect(rows.map((r) => [r.key, r.tone])).toEqual([
      ["review_backlog", "attention"],
      ["pod_update", "attention"],
    ]);
    const row = rows[1];
    expect(row.headline).toBe("The last update was rolled back");
    expect(row.action).toEqual({
      kind: "link",
      label: "Open pod updates",
      exit: { href: "/updates" },
    });
  });

  it("is urgent when the pod may be broken", () => {
    const { rows } = buildNeedsYou({
      sections: [],
      updateIssue: { ...rolledBack, kind: "down" },
    });
    expect(rows[0].tone).toBe("degraded");
  });

  it("never reaches a member, who cannot open Updates", () => {
    expect(
      buildNeedsYou({
        sections: [],
        updateIssue: rolledBack,
        audience: "member",
      }).rows
    ).toEqual([]);
  });
});

describe("formatAgeHours", () => {
  it("reads at a glance", () => {
    expect(formatAgeHours(0.2)).toBe("under an hour");
    expect(formatAgeHours(5.4)).toBe("5h");
    expect(formatAgeHours(200)).toBe("8 days");
  });
});

describe("homeSections", () => {
  it("leaves the review backlog to Requests: one number, one source", () => {
    const sections = [
      section("review_backlog", "attention", { pending: 3 }),
      section("failed_flows", "degraded", { failingFlows: 1 }),
    ];
    expect(homeSections(sections).map((s) => s.key)).toEqual(["failed_flows"]);
    expect(
      buildNeedsYou({ sections: homeSections(sections) }).rows.map((r) => r.key)
    ).not.toContain("review_backlog");
  });
});
