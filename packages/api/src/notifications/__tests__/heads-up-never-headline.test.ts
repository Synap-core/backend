/**
 * Decision a93a7086 Q9 (founder, 8 Dec 2026): notifications (status signals,
 * broken automations, what an automation says, such as a digest) leave
 * Needs-you and the questions package for a Heads-up lane. Live, 8 Dec:
 * "paused longer than planned" ×15 and ×35, "Automation stopped: …" and an
 * automation's "AI reports digest" sat in the headline under "questions".
 *
 * Read through the REAL resolver and union: `needsYouRole()` (an omitted role
 * resolves to "item", so a missing one fails here), `unionNeedsYou` (the rows
 * and their review package) and `countNeedsYou` (the number).
 *
 * The status-signal types are DERIVED from the registry (every `*.signal`
 * type), so a new subject type joins the scan by existing. The discriminator
 * is an ask that must stay a headline item filed under questions
 * (`inbox.email`): "every notification out of the headline" would pass
 * everything else here.
 *
 * NOT covered: types this decision did not name (`agent.task_failed`,
 * `connector.*`, `pod.update_*` stay items, pinned in
 * `informational-news-expires.test.ts`).
 */
import { describe, it, expect } from "vitest";
import { NOTIFICATION_REGISTRY, needsYouRole } from "../registry.js";
import {
  countNeedsYou,
  unionNeedsYou,
  type NotificationSignalInput,
} from "../../services/signals/needs-you-union.js";

const STATUS_SIGNALS = NOTIFICATION_REGISTRY.map((d) => d.type).filter((t) =>
  t.endsWith(".signal")
);
const HEADS_UP = [
  ...STATUS_SIGNALS,
  "automation.broken",
  "automation.notification",
] as const;

const row = (type: string, n: number): NotificationSignalInput => ({
  id: `n-${n}`,
  type,
  title: `${type} ${n}`,
  category: "system",
  // A readable target: a notification with none is a status, not a card.
  sourceType: "entity",
  sourceId: `src-${n}`,
  createdAt: new Date("2026-12-08T10:00:00Z"),
});

describe("notifications are heads-up, never headline items (decision a93a7086 Q9)", () => {
  it("the scan sees the status signals (non-vacuity)", () => {
    expect(STATUS_SIGNALS.sort()).toEqual(
      ["entity.signal", "session.signal", "track.signal"].sort()
    );
  });

  it.each(HEADS_UP)("%s resolves to the from_system role", (type) => {
    expect(needsYouRole(type)).toBe("from_system");
  });

  it("the union files them out of the headline, under heads-up; an ask stays a question", () => {
    const rows = [...HEADS_UP.map((t, i) => row(t, i)), row("inbox.email", 99)];
    const signals = unionNeedsYou({
      clusters: [],
      owedSlots: [],
      notifications: rows,
    });
    const byType = new Map(signals.map((s) => [s.notificationType, s]));
    for (const type of HEADS_UP) {
      expect({ type, cls: byType.get(type)?.needsYouClass }).toEqual({
        type,
        cls: "from_system",
      });
      expect({ type, pkg: byType.get(type)?.package }).toEqual({
        type,
        pkg: "heads-up",
      });
    }
    const ask = byType.get("inbox.email");
    expect(ask?.needsYouClass).toBeUndefined();
    expect(ask?.package).toBe("questions");

    const count = countNeedsYou({
      distinctClusters: 0,
      clustersTruncated: false,
      clusters: [],
      notifications: rows,
      notificationsTruncated: false,
      owedSlots: [],
      owedTruncated: false,
    });
    // Only the ask is a headline notification; every heads-up is in a fold.
    expect(count.notifications).toBe(1);
    expect(count.needsYou).toBe(1);
    expect(count.folds.fromSystem).toBe(HEADS_UP.length);
  });
});
