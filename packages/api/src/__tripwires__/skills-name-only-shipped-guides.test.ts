/**
 * TRIPWIRE — a shipped guide names only guides and documents that ship.
 *
 * Every pod gets `skills/`; a skill written on one pod, or a document of that
 * pod, reaches no other. Guides had come to point at both (`rules/…`,
 * `goals/…`, `reports/…`, "pod document <uuid>"), so an agent on any other pod
 * was sent to a page that does not exist.
 *
 * CHECKED in every topic, bundle and `_teaching.json` summary under `skills/`:
 *   1. a backticked `<package>/<stem>` or `system/<package>/<stem>` resolves
 *      to a shipped file (`skill` = the package itself);
 *   2. no document is named by its id: a UUID outside a fenced example.
 *
 * WHAT IT CANNOT SEE: a guide named without backticks or by its title.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = resolve(HERE, "../../../../skills");

/** Same shape as a guide slug, but something else: say what. */
const NOT_A_GUIDE = new Set([
  "multipart/form-data", // a content type
  "outputs/block", // a Hub route
  "packages/apply", // a Hub route
  "packages/catalog", // a folder
  "react-dom/client", // an import
  "react/jsx-dev-runtime", // an import
  "react/jsx-runtime", // an import
  "skill/create", // a governance subject and action
]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return name.endsWith(".md") || name === "_teaching.json" ? [p] : [];
  });
}

function shipped(slug: string): boolean {
  const [pkg, stem] = slug.replace(/^system\//, "").split("/");
  return existsSync(
    join(SKILLS_DIR, pkg!, `${stem === "skill" ? "SKILL" : stem}.md`)
  );
}

/** What `text` names that no other pod has. */
export function deadPointers(text: string): string[] {
  const prose = text.replace(/^```[\s\S]*?^```/gm, "");
  const slugs = [
    ...prose.matchAll(/`((?:system\/)?[a-z][a-z-]*\/[a-z0-9-]+)`/g),
  ]
    .map((m) => m[1]!)
    .filter((s) => !NOT_A_GUIDE.has(s) && !shipped(s));
  const ids = [
    ...prose.matchAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g),
  ].map((m) => m[0]);
  return [...slugs, ...ids];
}

describe("tripwire: a shipped guide names only what ships", () => {
  const files = walk(SKILLS_DIR);

  it("SELF-GUARD: fires on the pointers it retired, spares shipped ones", () => {
    expect(files.length).toBeGreaterThan(60);
    expect(deadPointers("Rule: `goals/where-work-goes`.")).toHaveLength(1);
    expect(
      deadPointers("pod document `645e384c-1dfb-4dca-957c-422245f2e5af`")
    ).toHaveLength(1);
    expect(
      deadPointers(
        "`system/synap/concepts`, `synap/lenses`, `system/surfaces/skill`, `packages/apply`"
      )
    ).toEqual([]);
  });

  it("no guide points at a skill or document of one pod", () => {
    const offenders = files.flatMap((f) =>
      deadPointers(readFileSync(f, "utf8")).map(
        (p) => `${relative(SKILLS_DIR, f)} → ${p}`
      )
    );
    expect(
      offenders,
      "This reaches every pod: name a guide under skills/, or say it here."
    ).toEqual([]);
  });
});
