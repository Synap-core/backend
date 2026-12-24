/**
 * TRIPWIRE — no Needs-you card in pod admin sends the reader to another app
 * (founder, 7 Dec 2026: "some cards asked to open on Relay or on the desktop
 * app. This is an issue … make sure that pod admin can handle these cards").
 *
 * Since 4 Dec 2026 pod admin is where the work-status pages live. A session
 * page's Needs you used to end a row it could not act on with "Act on it in
 * Relay or the Synap app."; each such row now has its act in place
 * (`app/_lib/object/views/owed-act.ts`), and a row that belongs to another
 * object opens that object's page. This test keeps the words from coming
 * back, in any shipped file of the app.
 *
 * SCANNED SET, derived: every non-test `.ts` / `.tsx` file under `app/` and
 * `lib/`, comments stripped (prose that tells this story is not a sentence a
 * reader sees). On the Needs-you surfaces themselves (Home's folder and the
 * session page's Needs you), the rule is wider: no "in the desktop app" link
 * and no exit into the desktop's Work at all (`WORK_EXIT`); Home's failing
 * flows and stuck runs open their own pages here instead.
 *
 * WHAT IT DOES NOT SEE, stated: a sentence built from pieces at run time, or
 * one held in another package. It catches the sentence that shipped and its
 * kin (Relay or the desktop app, in English and in French).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function sources(): Array<{ file: string; code: string }> {
  const out: Array<{ file: string; code: string }> = [];
  for (const dir of ["app", "lib"]) {
    for (const e of readdirSync(join(ROOT, dir), {
      withFileTypes: true,
      recursive: true,
    })) {
      if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) continue;
      const path = join(e.parentPath, e.name);
      out.push({
        file: relative(ROOT, path),
        code: strip(readFileSync(path, "utf8")),
      });
    }
  }
  return out;
}

/** Comments out: a comment may tell why the words were removed. */
function strip(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** "Go act in another app", the way the removed card said it. */
const ACT_IN_ANOTHER_APP: readonly RegExp[] = [
  /act on it in (?:relay|the synap app|the desktop app|the app)/i,
  /relay or the (?:synap|desktop) app/i,
  /agissez[- ]en dans relay/i,
  /relay ou l[’']app(?:lication)? (?:synap|de bureau)/i,
];

function hits(code: string): string[] {
  return ACT_IN_ANOTHER_APP.filter((re) => re.test(code)).map((re) =>
    String(re)
  );
}

/** The files that draw what needs you: Home, and a session's Needs you. */
const NEEDS_YOU_SURFACE: readonly RegExp[] = [
  /^app\/\(admin\)\/home\//,
  /^app\/_lib\/object\/views\/(?:session-needs-you|owed-act)\.tsx?$/,
];

/** On those surfaces, any door into another app. */
const OPEN_IN_ANOTHER_APP: readonly RegExp[] = [
  /in the desktop app/i,
  /(?:dans )?l[’']app(?:lication)? de bureau/i,
  /\bWORK_EXIT\b/,
];

function surfaceHits(code: string): string[] {
  return OPEN_IN_ANOTHER_APP.filter((re) => re.test(code)).map((re) =>
    String(re)
  );
}

describe("tripwire: pod admin acts on its Needs-you cards itself", () => {
  const files = sources();

  it("NON-VACUITY: the scan reads the session page's Needs you", () => {
    expect(
      files.some((f) =>
        f.file.endsWith("_lib/object/views/session-needs-you.tsx")
      )
    ).toBe(true);
    expect(files.length).toBeGreaterThan(100);
  });

  it("SELF-CHECK: the rule sees the sentence that shipped, and spares a comment", () => {
    expect(
      hits('const ACT_ELSEWHERE = "Act on it in Relay or the Synap app.";')
    ).not.toEqual([]);
    expect(
      hits(strip("// it said: Act on it in Relay or the Synap app"))
    ).toEqual([]);
    expect(hits('"Approve it in Relay on your phone, with Face ID."')).toEqual(
      []
    );
  });

  it("NON-VACUITY: the Needs-you surfaces are found, and the wider rule bites", () => {
    const surface = files.filter((f) =>
      NEEDS_YOU_SURFACE.some((re) => re.test(f.file))
    );
    expect(surface.map((f) => f.file)).toEqual(
      expect.arrayContaining([
        "app/(admin)/home/page.tsx",
        "app/(admin)/home/_lib/needs-you.ts",
        "app/(admin)/home/_lib/copy.ts",
        "app/_lib/object/views/session-needs-you.tsx",
      ])
    );
    expect(
      surfaceHits('label: "Open in the desktop app", exit: WORK_EXIT.failed')
    ).toHaveLength(2);
    expect(surfaceHits('"Ouvrir Work dans l’app de bureau"')).toHaveLength(1);
  });

  it("no Needs-you surface opens another app", () => {
    const found = files
      .filter((f) => NEEDS_YOU_SURFACE.some((re) => re.test(f.file)))
      .flatMap((f) => surfaceHits(f.code).map((re) => `${f.file}: ${re}`));
    expect(found).toEqual([]);
  });

  it("no shipped file tells the reader to act on a card in another app", () => {
    const found = files.flatMap((f) =>
      hits(f.code).map((re) => `${f.file}: ${re}`)
    );
    expect(found).toEqual([]);
  });
});
