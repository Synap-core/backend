/**
 * Every notification names what it is about, or says by a named reason that it
 * is about no record (`notifications/notice-subject.ts`), so the door can ask
 * whether its reader may open it.
 *
 * Two halves: every registry type has a rule; every notice a producer builds
 * (an object literal with a `sourceType`, in a file of the notification door)
 * carries a `sourceId`, or is of types that need none.
 *
 * A failure gives a COUNT. The names are shown on your machine only: run this
 * file with NAME_THEM=1.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  NOTICE_SUBJECTS,
  noticeSubjects,
} from "../notifications/notice-subject.js";
import { NOTIFICATION_REGISTRY } from "../notifications/registry.js";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const TYPES = NOTIFICATION_REGISTRY.map((d) => d.type);
const SKIPPED = ["node_modules", "dist", "__tests__", "__tripwires__"];

/** A file that builds notices: it names the door, its slot or its input. */
const BUILDS_NOTICES =
  /NotificationService|createNotificationViaService|ReactionNotice|CreateNotificationInput/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.includes(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.ts$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** May a notice of `type`, kept in a space or not, go without a `sourceId`? */
function needsNoId(type: string): boolean {
  return [null, "a-space"].every((workspaceId) => {
    const s = noticeSubjects({ type, sourceType: "system", workspaceId });
    return "reason" in s || s.about.every((a) => a.id !== null);
  });
}

/** The registry types a file spells, whole or by a composed prefix. */
function typesNamedIn(source: string): string[] {
  const prefixes = [...source.matchAll(/`([a-z._]+\.)\$\{/g)].map((m) => m[1]!);
  return TYPES.filter(
    (t) =>
      source.includes(`"${t}"`) ||
      prefixes.some((prefix) => t.startsWith(prefix))
  );
}

function noticesIn(
  name: string,
  source: string
): Array<{ at: string; named: boolean }> {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const found: Array<{ at: string; named: boolean }> = [];
  const nameOf = (p: ts.ObjectLiteralElementLike) =>
    p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
      ? p.name.text
      : null;
  const visit = (node: ts.Node) => {
    if (
      ts.isObjectLiteralExpression(node) &&
      // `{ type, sourceType }` alone is a table's row, not a notice.
      node.properties.length > 2 &&
      node.properties.some((p) => nameOf(p) === "sourceType")
    ) {
      const carriesId = node.properties.some(
        (p) =>
          nameOf(p) === "sourceId" ||
          (ts.isSpreadAssignment(p) && /\bsourceId\b/.test(p.getText(file)))
      );
      const type = node.properties.find((p) => nameOf(p) === "type");
      const types =
        type &&
        ts.isPropertyAssignment(type) &&
        ts.isStringLiteral(type.initializer)
          ? [type.initializer.text]
          : typesNamedIn(source);
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      found.push({
        at: `${name}:${line + 1}`,
        named: carriesId || (types.length > 0 && types.every(needsNoId)),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function expectNone(what: string, names: string[]) {
  if (process.env.NAME_THEM && !process.env.CI) console.info(names.join("\n"));
  expect(
    names.length,
    `${names.length} ${what}. To see which, run this file on your machine with NAME_THEM=1.`
  ).toBe(0);
}

describe("every notification names its subject", () => {
  it("each type says what it is about, or why it is about no record", () => {
    expectNone(
      "notification types without a rule in notice-subject.ts",
      TYPES.filter((t) => !Object.hasOwn(NOTICE_SUBJECTS, t))
    );
  });

  it("each notice a producer builds carries the id of its subject", () => {
    const notices = ["api/src", "jobs/src"]
      .flatMap((dir) => sources(join(PACKAGES, dir)))
      .flatMap((path) => {
        const source = readFileSync(path, "utf8");
        return BUILDS_NOTICES.test(source)
          ? noticesIn(relative(PACKAGES, path), source)
          : [];
      });
    // The scan reaches the producers.
    expect(notices.length).toBeGreaterThan(40);
    expectNone(
      "notices without the sourceId their type needs",
      notices.filter((n) => !n.named).map((n) => n.at)
    );
  });

  it("sees a notice with no subject", () => {
    const named = (text: string) => noticesIn("x.ts", text).map((n) => n.named);
    expect(
      named(`create({ type: "chat.mention", sourceType: "system", data })`)
    ).toEqual([false]);
    expect(
      named(`create({ type: "chat.mention", sourceType: "system", sourceId })`)
    ).toEqual([true]);
    expect(
      named(`create({ type: "pod.update_failed", sourceType: "system", data })`)
    ).toEqual([true]);
    expect(named(`create({ type, sourceType: "system", data })`)).toEqual([
      false,
    ]);
  });
});
