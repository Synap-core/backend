import { describe, expect, it } from "vitest";
import ts from "typescript";
import {
  at,
  scanTableWrites,
  writesIn,
  type TableWrite,
} from "./table-writes.js";

/**
 * TRIPWIRE — a goal's status (`project_tracks.status`) has ONE writer:
 * `TrackRepository.transitionStatus`, the compare-and-set that also owes the
 * goal's transition. A second writer moves a goal nobody hears about.
 *
 * Outside the door file, an UPDATE (or upsert) is refused when its SET names
 * `status` OR cannot be read (a variable, a call, a computed key, a spread of
 * one, or a `.set` not chained on the update call). Inside the door file, a SET that names `status` must be in
 * `transitionStatus`.
 *
 * NOT covered: inside the door file, a `status` reaching a SET through a
 * spread or variable (`...goalSet(patch.goal)`); an INSERT (a goal is born
 * with its status, that is not a move); SQL text whose `status` sits in
 * another string; and everything `table-writes.ts` says it cannot see.
 */
const TABLE = { name: "projectTracks", sqlName: "project_tracks" };
const DOOR = "packages/database/src/repositories/track-repository.ts";
const DOOR_METHOD = "transitionStatus";

/** "names": writes `status`. "unreadable": cannot tell. "no": does not. */
type Verdict = "names" | "unreadable" | "no";

const worst = (vs: Verdict[]): Verdict =>
  vs.includes("names")
    ? "names"
    : vs.includes("unreadable")
      ? "unreadable"
      : "no";

function verdictOf(e: ts.Expression): Verdict {
  if (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e)
  )
    return verdictOf(e.expression);
  if (ts.isConditionalExpression(e))
    return worst([verdictOf(e.whenTrue), verdictOf(e.whenFalse)]);
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return verdictOf(e.right);
    if (
      op === ts.SyntaxKind.QuestionQuestionToken ||
      op === ts.SyntaxKind.BarBarToken
    )
      return worst([verdictOf(e.left), verdictOf(e.right)]);
    return "unreadable";
  }
  if (ts.isObjectLiteralExpression(e)) {
    return worst(
      e.properties.map((p): Verdict => {
        if (ts.isSpreadAssignment(p)) return verdictOf(p.expression);
        const name = p.name;
        if (!name || ts.isComputedPropertyName(name)) return "unreadable";
        return (ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
          name.text === "status"
          ? "names"
          : "no";
      })
    );
  }
  if (
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(e) && e.text === "undefined")
  )
    return "no";
  return "unreadable";
}

function statusVerdict(w: TableWrite): Verdict {
  if (w.sql !== undefined)
    return w.op !== "delete" && /\bset\b[\s\S]*\bstatus\b/i.test(w.sql)
      ? "names"
      : "no";
  // An update whose `.set` is not chained on the call (`const q =
  // tx.update(T); await q.set({ status })`) has no readable values.
  if (w.unreadableSet) return "unreadable";
  return worst(w.sets.map(verdictOf));
}

function offends(w: TableWrite): boolean {
  const verdict = statusVerdict(w);
  if (w.file === DOOR) return verdict === "names" && w.within !== DOOR_METHOD;
  return verdict !== "no";
}

const SCAN = scanTableWrites(TABLE);

describe("project_tracks.status has one writer: transitionStatus", () => {
  it("non-vacuity: the walk sees the door and the other goal writers", () => {
    expect(SCAN.visited).toBeGreaterThan(1000);
    expect(SCAN.writes.length).toBeGreaterThanOrEqual(5);
    // The door's own status write is recognised, so its exemption is real.
    expect(
      SCAN.writes
        .filter((w) => w.file === DOOR && statusVerdict(w) === "names")
        .map((w) => w.within)
    ).toEqual([DOOR_METHOD]);
    // A writer outside the door is seen (and read as clean).
    expect(
      SCAN.writes.some((w) =>
        w.file.endsWith("services/tracks/goal-move-apply.ts")
      )
    ).toBe(true);
  });

  it("self-check: the detector sees each shape it hunts, and not the others", () => {
    const red = (src: string, file = "x.ts") =>
      writesIn(file, src, TABLE).some(offends);
    expect(red(`db.update(projectTracks).set({ status: "done" });`)).toBe(true);
    expect(red(`tx.update(schema.projectTracks).set({ "status": s });`)).toBe(
      true
    );
    expect(
      red(
        `import { projectTracks as t } from "@synap/database";\ndb.update(t).set({ status: s });`
      )
    ).toBe(true);
    expect(
      red(`const t = schema.projectTracks;\ndb.update(t).set({ status: s });`)
    ).toBe(true);
    expect(red(`db.update(projectTracks).set(values).where(w);`)).toBe(true);
    expect(red(`db.update(projectTracks).set({ ...patch });`)).toBe(true);
    expect(
      red(`db.update(projectTracks).set({ a, ...(c ? { status } : {}) });`)
    ).toBe(true);
    expect(
      red(
        `db.insert(projectTracks).values(v).onConflictDoUpdate({ target: t, set: { status: s } });`
      )
    ).toBe(true);
    expect(
      red("db.execute(sql`UPDATE project_tracks SET status = 'done'`);")
    ).toBe(true);
    expect(
      red("db.execute(sql`UPDATE ${projectTracks} SET status = ${s}`);")
    ).toBe(true);
    // A `.set` that is not chained on the update call cannot be read.
    expect(
      red(
        `const q = tx.update(projectTracks);\nawait q.set({ status: s }).where(w);`
      )
    ).toBe(true);
    expect(red(`const q = tx.update(projectTracks); await q.set(v);`)).toBe(
      true
    );
    // In the door file: only its one method may name it.
    expect(
      red(
        `class R { rename() { return this.db.update(projectTracks).set({ status: s }); } }`,
        DOOR
      )
    ).toBe(true);
    expect(
      red(
        `class R { transitionStatus() { return tx.update(projectTracks).set({ status: s }); } }`,
        DOOR
      )
    ).toBe(false);
    // Not a status write:
    expect(red(`db.update(projectTracks).set({ projectId, updatedAt });`)).toBe(
      false
    );
    expect(red(`db.insert(projectTracks).values({ status: "active" });`)).toBe(
      false
    );
    expect(red(`db.update(projects).set({ status: s });`)).toBe(false);
    expect(red(`db.select().from(projectTracks).where(w);`)).toBe(false);
  });

  it("no code but transitionStatus writes a goal's status", () => {
    expect(
      SCAN.writes.filter(offends).map(at),
      `These write (or may write) project_tracks.status outside ${DOOR_METHOD} (${DOOR}). Move a goal through the status door; keep other patches a readable object literal without status.`
    ).toEqual([]);
  });
});
