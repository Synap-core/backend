import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";

/**
 * A room opens beside the page first, from every door (founder, 19 Dec
 * 2026: "the room is still not opened as a side panel, but as a full view,
 * I asked to be opened as side panel at first!"). Full screen stays one step
 * away: the panel's "Open as a page", a modifier click, a copied link.
 *
 * The beside doors (`app/_lib/beside/beside-door.tsx`): `BesideFirstLink`
 * (a link), `useOpenBesideFirst` (a button), `ObjectPageLink` (a link whose
 * object is known only at run time: a room's page goes beside), and the
 * scope nav's `scopeBesideObject`. Frames go through `handleFrameLink` /
 * `handleFrameOpen` with `env.beside` (tested in `html-frame-links.test.ts`).
 *
 * Scanned, in every non-test source file of the app (walked, never listed):
 *   1. a ROOM DOOR: a hand-built `/open/channel` path, or `objectPage(…)`,
 *      `openPath(…)` or an `objectKind:` naming `"channel"`. Each one has a
 *      beside door within its few lines around it;
 *   2. an object link drawn as a plain `<Link>` whose page is known only at
 *      run time (`const href = objectPage(item.kind, …)` then
 *      `<Link href={href}>`): it may be a room's, so it is an
 *      `ObjectPageLink`;
 *   3. a beside door on a route with no beside host: only the console
 *      (`app/(admin)`, `AdminShell`), the receiver pages (`app/open`,
 *      `app/proposal`, `ReceiverBeside`) and the shared bodies they draw
 *      (`app/_lib`) have one.
 *
 * `EXCEPTIONS` lists a justified bypass with its reason; a stale entry
 * (one the scan no longer finds) fails too.
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "__tripwires__",
  ".turbo",
  "coverage",
]);

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry)) continue;
      if (/\.test\.tsx?$/.test(entry) || /\.d\.ts$/.test(entry)) continue;
      out.push(full);
    }
  };
  walk(APP_ROOT);
  return out;
}

/** A justified bypass: `<file relative to the app>: <hit>` → why. */
const EXCEPTIONS: Readonly<Record<string, string>> = {};

const ROOM_DOORS: readonly RegExp[] = [
  /["'`]\/open\/channel\b/g,
  /\b(?:objectPage|openPath)\([^()]*["']channel["']/g,
  /\bobjectKind:\s*["']channel["']/g,
];
const BESIDE_DOOR =
  /\b(?:BesideFirstLink|useOpenBesideFirst|ObjectPageLink|scopeBesideObject)\b/;
/** Lines before and after a room door where its beside door must be. */
const WINDOW_BEFORE = 12;
const WINDOW_AFTER = 20;

/** A dynamic object page: `objectPage(` whose kind is not a literal. */
const DYNAMIC_PAGE_VAR =
  /\bconst\s+(\w+)\s*=[^;]*?\bobjectPage\(\s*(?!["'`])[^)]/g;
const INLINE_DYNAMIC_LINK = /<Link\b[^>]*\bhref=\{\s*objectPage\(\s*(?!["'`])/g;

function lineOf(code: string, index: number): number {
  return code.slice(0, index).split("\n").length - 1;
}

/** Each way `src` opens a room, or may, without the beside door. */
export function roomDoorBypasses(src: string): string[] {
  const code = stripComments(src, "ts");
  const lines = code.split("\n");
  const out: string[] = [];
  for (const re of ROOM_DOORS) {
    for (const m of code.matchAll(re)) {
      const at = lineOf(code, m.index!);
      const near = lines
        .slice(Math.max(0, at - WINDOW_BEFORE), at + WINDOW_AFTER + 1)
        .join("\n");
      if (!BESIDE_DOOR.test(near)) out.push(`room door ${m[0]}`);
    }
  }
  for (const m of code.matchAll(DYNAMIC_PAGE_VAR)) {
    const name = m[1]!;
    // Read up to the next `const <name> =` (another function's own href).
    const rest = code.slice(m.index! + m[0].length);
    const next = rest.search(new RegExp(`\\bconst\\s+${name}\\s*=`));
    const scope = next < 0 ? rest : rest.slice(0, next);
    const plain = new RegExp(`<Link\\b[^>]*\\bhref=\\{\\s*${name}\\s*\\}`);
    if (plain.test(scope)) out.push(`plain <Link> to a run-time page ${name}`);
  }
  for (const _ of code.matchAll(INLINE_DYNAMIC_LINK)) {
    out.push("plain <Link> to a run-time page objectPage(…)");
  }
  return out;
}

/** The routes whose pages hold a beside host (or are drawn inside one). */
const HOSTED = [
  `app${sep}(admin)${sep}`,
  `app${sep}open${sep}`,
  `app${sep}proposal${sep}`,
  `app${sep}_lib${sep}`,
];

describe("every room opens beside the page first", () => {
  it("the scan sees each bypass, and not the beside doors (fixture)", () => {
    const fixture = [
      "const a = `/open/channel/${id}`;",
      'const b = objectPage("channel", id);',
      "const c = openIn({",
      '  kind: "object",',
      '  objectKind: "channel",',
      "  id,",
      "}).href;",
      "const href = objectPage(item.kind, item.id);",
      "const el = <Link href={href}>x</Link>;",
      "const el2 = <Link href={objectPage(door.kind, door.id)}>x</Link>;",
      'const ok = objectPage("session", id);',
      '// `/open/channel/:id` and objectPage("channel", id) in prose',
    ].join("\n");
    expect(roomDoorBypasses(fixture)).toEqual([
      "room door `/open/channel",
      'room door objectPage("channel"',
      'room door objectKind: "channel"',
      "plain <Link> to a run-time page href",
      "plain <Link> to a run-time page objectPage(…)",
    ]);
    // The same doors drawn through a beside door pass.
    const fixed = [
      'const b = objectPage("channel", id);',
      'const el = <BesideFirstLink kind="channel" id={id} href={b} />;',
      "const href = objectPage(item.kind, item.id);",
      "const el2 = <ObjectPageLink href={href}>x</ObjectPageLink>;",
    ].join("\n");
    expect(roomDoorBypasses(fixed)).toEqual([]);
  });

  it("no pod-admin source opens a room around the beside door", () => {
    const files = sourceFiles();
    // Non-vacuity: the walk reaches the app, and the scan finds room doors.
    expect(files.length).toBeGreaterThan(200);
    const hits = files.flatMap((f) =>
      roomDoorBypasses(readFileSync(f, "utf8")).map(
        (hit) => `${relative(APP_ROOT, f)}: ${hit}`
      )
    );
    const offenders = hits.filter((h) => !Object.hasOwn(EXCEPTIONS, h));
    expect(offenders).toEqual([]);
    // A stale exception is a lie about the code: remove it.
    const stale = Object.keys(EXCEPTIONS).filter((k) => !hits.includes(k));
    expect(stale).toEqual([]);
  });

  it("the room doors the scan reads are there (it is not blind)", () => {
    const files = sourceFiles();
    const withRoomDoor = files.filter((f) => {
      const code = stripComments(readFileSync(f, "utf8"), "ts");
      return ROOM_DOORS.some((re) => new RegExp(re.source).test(code));
    });
    // The session's room, a run's conversation, a capture's room, an
    // answer's conversation, the scope nav's chats, a landed record.
    expect(withRoomDoor.length).toBeGreaterThanOrEqual(5);
  });

  it("a beside door is drawn only where a beside host holds the page", () => {
    const outside = sourceFiles()
      .filter((f) =>
        BESIDE_DOOR.test(stripComments(readFileSync(f, "utf8"), "ts"))
      )
      .map((f) => relative(APP_ROOT, f))
      .filter((f) => !HOSTED.some((root) => f.startsWith(root)));
    expect(outside).toEqual([]);
  });

  it("a room opened by a link that skips every door still ends beside", () => {
    const read = (f: string) =>
      stripComments(readFileSync(join(APP_ROOT, f), "utf8"), "ts");
    // A: the room's full page goes back beside the page it came from
    // (a kind-less `/open/<id>` redirects to it), unless full screen was asked.
    expect(read("app/open/_views/channel-view.tsx")).toMatch(
      /useRoomArrivesBeside\(\s*id\s*,\s*frame\s*===\s*OPEN_FRAME\s*\)/
    );
    expect(read("app/_lib/beside/room-arrival.ts")).toMatch(
      /router\.replace\(\s*href\s*\)/
    );
    // The panel's Full screen is the one explicit way to the full page.
    expect(read("app/_lib/beside/beside-panel.tsx")).toMatch(
      /markFullScreen\([^)]*\)[\s\S]*router\.push\(\s*page\s*\)/
    );
    // B: the host turns a plain click on any room link into an open.
    expect(read("app/_lib/beside/beside-host.tsx")).toMatch(
      /useRoomLinksOpenBeside\(\s*door\s*\)/
    );
    expect(read("app/_lib/beside/room-host-hooks.ts")).toMatch(
      /\.open\(\s*"channel"[\s\S]*addEventListener\(\s*"click"/
    );
  });
});
