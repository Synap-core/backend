/**
 * TRIPWIRE — nothing writes the `notifications` table except the ONE write door.
 *
 * ── The defect this closes, and why it is worse than it sounds ──────────────
 * Three producers in `@synap/jobs` used to `db.insert(notifications)` directly,
 * because `NotificationService.create` lives in `@synap/api` and jobs cannot
 * import it (api depends on jobs, not the reverse). The obvious consequence was
 * "those notifications ignore preferences and never push".
 *
 * The REAL consequence was worse. `agent.task_failed` and `ai.proactive.insight`
 * each ALSO have a compliant producer in `packages/api`, so those two types were
 * PARTIALLY governed: muting `agent.task_failed` silenced failures reported
 * through the Hub REST door while headless A2AI turn failures kept arriving. A
 * switch that works sometimes does not read as a bug — it reads as a flaky
 * setting, or as user error. It is the hardest class of defect to diagnose from
 * the outside, and NEITHER producer looks wrong when read on its own. Only
 * asking "does this type have a SECOND producer?" surfaces it.
 *
 * `utils/notification-creator.ts` (the `registerNotificationCreator` IoC slot)
 * removed the reason to bypass. This tripwire removes the possibility.
 *
 * ── DERIVED, not a list ────────────────────────────────────────────────────
 * Every non-test source file of every package and app is scanned
 * (`source-scope.ts`), so a new one joins BY EXISTING. The only file that may
 * insert is the door itself.
 *
 * ── What it does NOT cover ─────────────────────────────────────────────────
 * Granularity is the FILE: the door could grow a second insert and stay green.
 * Updates and deletes of the table are not restricted here. See
 * `table-writes.ts` for the insert shapes it cannot see.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { getNotificationDef } from "../notifications/registry.js";
import { REPO } from "./source-scope.js";
import { at, scanTableWrites, writesIn } from "./table-writes.js";

const JOBS_SRC = join(REPO, "packages/jobs/src");
const TABLE = { name: "notifications", sqlName: "notifications" };
const DOOR = "packages/api/src/notifications/NotificationService.ts";

describe("TRIPWIRE: notifications have ONE write door", () => {
  const scan = scanTableWrites(TABLE);
  const inserts = scan.writes.filter((w) => w.op === "insert");

  it("non-vacuity: the walk covers every package and sees the door's insert", () => {
    expect(scan.visited).toBeGreaterThan(1000);
    expect(inserts.map((w) => w.file)).toContain(DOOR);
    // Writes from other packages are seen too (the walk is not jobs-only).
    for (const prefix of ["packages/jobs/", "packages/database/"]) {
      expect(scan.writes.some((w) => w.file.startsWith(prefix))).toBe(true);
    }
  });

  it("self-check: the detector sees a literal sample of what it hunts", () => {
    const seen = (src: string) =>
      writesIn("x.ts", src, TABLE).some((w) => w.op === "insert");
    expect(seen("await db.insert(notifications).values({});")).toBe(true);
    expect(seen("await tx.insert(schema.notifications).values({});")).toBe(
      true
    );
    expect(seen("await db.execute(sql`INSERT INTO notifications (id)`);")).toBe(
      true
    );
    expect(seen("await db.insert(chatTurns).values({});")).toBe(false);
    expect(seen("// db.insert(notifications)")).toBe(false);
  });

  it("no file but the door inserts into `notifications`", () => {
    expect(
      inserts.filter((w) => w.file !== DOOR).map(at),
      `These write \`notifications\` directly, bypassing NotificationService — so routing preferences, quiet hours and push do NOT apply to them, and any settings switch for their type is a lie. Call NotificationService.create (packages/api), or \`createNotificationViaService\` (utils/notification-creator.ts) from packages/jobs.`
    ).toEqual([]);
  });
});

/**
 * A producer routed through the door can only emit a type the REGISTRY knows:
 * `NotificationService.create` logs "Unknown notification type — skipping" and
 * writes nothing otherwise. So a producer whose type vocabulary is WIDER than
 * the registry does not merely lose governance — it loses the notification.
 *
 * That was live. `ProactiveMessageType` has SEVEN members and the registry
 * declared FIVE (`suggestion` and `alert` were missing), which did not matter
 * while the producer inserted directly and would have silently dropped two of
 * seven proactive notifications the moment it was routed. This derives the
 * union from the producer's own source so the two can never drift again.
 */
describe("TRIPWIRE: every proactive type a routed producer can emit is in the registry", () => {
  const PROACTIVE_POST = join(JOBS_SRC, "utils/proactive-post.ts");

  const members = (() => {
    const src = readFileSync(PROACTIVE_POST, "utf8");
    const m = src.match(/export type ProactiveMessageType\s*=([\s\S]*?);/);
    if (!m) {
      throw new Error(
        "Could not parse ProactiveMessageType from proactive-post.ts — the tripwire's subject moved; move the tripwire, do not delete it."
      );
    }
    return [...m[1]!.matchAll(/"([a-z_]+)"/g)].map((x) => x[1]!);
  })();

  it("parsed a plausible union (non-vacuity)", () => {
    // A regex that matched nothing would make the loop below iterate zero times
    // and pass forever.
    expect(members.length).toBeGreaterThanOrEqual(5);
    expect(members).toContain("morning_briefing");
    // The two that were missing, named so a silent removal is visible.
    expect(members).toContain("suggestion");
    expect(members).toContain("alert");
  });

  it.each(members.map((m) => [m]))(
    "ai.proactive.%s is declared in NOTIFICATION_REGISTRY",
    (member) => {
      expect(
        getNotificationDef(`ai.proactive.${member}`),
        `ProactiveMessageType "${member}" has no registry row, so routing it through NotificationService.create would write NOTHING — the notification is lost, not merely ungoverned. Add a row to registry.ts.`
      ).toBeTruthy();
    }
  );
});
