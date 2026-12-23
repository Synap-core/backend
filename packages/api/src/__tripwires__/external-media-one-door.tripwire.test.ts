import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * TRIPWIRE G2 — outside media enter the pod through ONE door.
 *
 * Design "one door for outside media" (pod document a16285af, finding
 * 9f485d09): six concurrent ways turned a URL into stored bytes (store_file's
 * sourceUrl, inbound attachments, the Library copy, the entity cover copy, the
 * PDF verbs, request_upload), each with its own fetch, its own caps and its
 * own idea of a failure. The one door is `holdExternalMedia`
 * (`services/media-copy/hold-external-media.ts`) on top of ONE byte layer
 * (`acquire-media-bytes.ts`), the only place a remote fetch and a store meet.
 *
 * THE RULE: a non-test file under `packages/api/src` that references BOTH a
 * remote fetcher AND a store is the door or its byte layer. A new file that
 * fetches outside media and stores them on its own fails here, by name: call
 * `holdExternalMedia` instead (or, for a cache whose record is not a file,
 * `acquireMediaBytes` with `as: copy`, as the two media copies do).
 *
 *   fetcher = an exported async function PARSED from the fetcher modules
 *             (remote-fetch.ts, fetch-video.ts, acquire-media-bytes.ts:
 *             never a hand list; `fetch-image.ts` left the list when its dead
 *             `fetchExternalImage` was deleted: it holds image bounds and
 *             types only, no fetcher; `export async
 *             function f` and `export const f = async ...`), or any value import
 *             (static, re-export or dynamic) of one of those module paths, so
 *             `import * as rf` and `import { fetchGuardedBytes as g }` are
 *             caught too;
 *   store   = storeDocumentFromBuffer | createGovernedFileEntityFromBuffer |
 *             createGovernedFileEntityForStoredDocument | storeEntitySourceBlob
 *             | stageSourceBlob | uploadStream | `storedObject:`.
 *
 * THE BASELINE only shrinks, and is EMPTY since PR 3 of the design: the
 * Library copy and the entity cover copy, its two entries (the scan found
 * exactly these two besides the door on 2026-12-07), now fetch and store
 * through the byte layer (`acquireMediaBytes`, `as: copy`). A baseline file
 * that no longer matches fails too, so an entry added back cannot rot.
 *
 * WHAT IT CANNOT SEE (measured by reading the scan, not assumed):
 *   - granularity is the FILE: a baseline file may add a second fetch+store
 *     path and stay green; a file that fetches and hands the bytes to another
 *     file that stores is two files, neither flagged (measured: the deleted
 *     store_file path, entity.ts calling `fetch-url-file.ts`, had exactly
 *     that shape and would not have been flagged; the pre-change inbound
 *     runner, one file, IS flagged when its old text is scanned);
 *   - only static text: a fetcher reached by a computed name, `eval`, a
 *     string-built import path, or a module outside the three fetcher modules
 *     (a raw `fetch()` + `storage.upload`) is invisible;
 *   - a BARREL re-export alias across files: `export { fetchGuardedBytes as
 *     grab } from "./remote-fetch.js"` in an index, `grab` imported from that
 *     index elsewhere: the consumer names neither a parsed fetcher nor a
 *     fetcher module path (the barrel itself is flagged only if it stores);
 *   - fetch in file A, store in file B (the granularity above);
 *   - a BACKTICK dynamic import (`import(\`./remote-fetch.js\`)`): the
 *     module pattern reads quoted paths only;
 *   - a fetcher ADDED back to `fetch-image.ts` (no longer a fetcher module);
 *   - a raw `safePublicFetch` / `webGet` and a raw `storage.upload` (neither
 *     is a fetcher nor in the store pattern): `services/library/page-html.ts`
 *     (:51, a page's HTML) and `services/library/light-read-deps.ts` (:140,
 *     extracted text) have that shape and stay green (verified by grep on
 *     2026-12-07: neither names a fetcher, a fetcher module or a store);
 *   - an `export const f: <type with "=>"> = async ...` (the annotation is
 *     read up to its first `=`);
 *   - anything outside `packages/api/src` (SRC): `packages/jobs` and
 *     `packages/database` are not scanned;
 *   - `import type` is not a reference (types carry no bytes).
 * To defeat it on purpose: fetch with a raw `safePublicFetch` and store with
 * `storage.upload` directly. That is why the door's own fetch goes through
 * the fetcher modules, and why a reviewer reads any new `storage.upload`.
 *
 * UNRUN on the authoring machine. Revert reasoning: add
 * `import { fetchGuardedBytes } from "../media-copy/remote-fetch.js"` and a
 * `storeDocumentFromBuffer(` call to any other file and "the flagged set is
 * the door plus the baseline" goes red naming it; move a baseline file onto
 * the door and the shrink test goes red until the entry is removed.
 */

const SRC = join(process.cwd(), "src");
const MEDIA_COPY = join(SRC, "services", "media-copy");
const FETCHER_MODULES = [
  "remote-fetch",
  "fetch-video",
  "acquire-media-bytes",
] as const;

/** The door and its byte layer: the only files allowed to fetch AND store. */
const DOOR = [
  "services/media-copy/acquire-media-bytes.ts",
  "services/media-copy/hold-external-media.ts",
];

/** Ratchet: only shrinks. Empty since PR 3 (both copies moved onto the byte layer). */
const BASELINE: string[] = [];

const STORE_RE =
  /\b(?:storeDocumentFromBuffer|createGovernedFileEntityFromBuffer|createGovernedFileEntityForStoredDocument|storeEntitySourceBlob|stageSourceBlob|uploadStream)\b|\bstoredObject\s*:/;

/**
 * The async functions a module exports: `export async function f` (a
 * generator too) and `export const|let f = async ...` (an arrow or a
 * function expression, with or without a type annotation).
 */
function exportedAsyncNames(src: string): string[] {
  const re =
    /^export\s+(?:async\s+function\s*\*?\s*(\w+)|(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*async\b)/gm;
  return [...src.matchAll(re)].map((x) => (x[1] ?? x[2])!);
}

function fetcherNames(): string[] {
  const names = new Set<string>();
  for (const m of FETCHER_MODULES) {
    const src = stripComments(
      readFileSync(join(MEDIA_COPY, `${m}.ts`), "utf8"),
      "ts"
    );
    for (const name of exportedAsyncNames(src)) names.add(name);
  }
  return [...names];
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (
        !["node_modules", "dist", "__tests__", "__tripwires__"].includes(e.name)
      ) {
        sourceFiles(p, acc);
      }
    } else if (
      e.name.endsWith(".ts") &&
      !e.name.endsWith(".d.ts") &&
      !e.name.endsWith(".test.ts")
    ) {
      acc.push(p);
    }
  }
  return acc;
}

function scanner(names: string[]) {
  const nameRe = new RegExp(`\\b(?:${names.join("|")})\\b`);
  const mods = FETCHER_MODULES.join("|");
  // A VALUE import/re-export of a fetcher module (never `import type`), or a
  // dynamic import of one.
  const moduleRe = new RegExp(
    `(?:^|[^\\w])(?:import|export)\\s+(?!type\\b)[^;]*?from\\s*["'][^"']*/(?:${mods})(?:\\.js)?["']` +
      `|import\\(\\s*["'][^"']*/(?:${mods})(?:\\.js)?["']\\s*\\)`,
    "m"
  );
  return (source: string): boolean => {
    const code = stripComments(source, "ts");
    return (nameRe.test(code) || moduleRe.test(code)) && STORE_RE.test(code);
  };
}

describe("tripwire G2: outside media enter through one door", () => {
  const names = fetcherNames();
  const flags = scanner(names);
  const files = sourceFiles(SRC);
  const flagged = files
    .filter((f) => flags(readFileSync(f, "utf8")))
    .map((f) =>
      f
        .slice(SRC.length + 1)
        .split("\\")
        .join("/")
    )
    .sort();

  it("is not vacuous: it scans the tree, parses the fetchers and sees a literal sample", () => {
    expect(files.length).toBeGreaterThanOrEqual(200);
    expect(names.length).toBeGreaterThanOrEqual(4);
    expect(names).toEqual(
      expect.arrayContaining([
        "fetchGuardedBytes",
        "openGuardedMedia",
        "fetchExternalVideoToSink",
        "acquireMediaBytes",
      ])
    );
    // The parser sees every export shape of an async fetcher (fails with
    // the old function-only parser: the arrow forms are missed).
    expect(
      exportedAsyncNames(`export async function a(u) {}
export const b = async (u: string) => u;
export const c: Grab = async function (u) {};
export let d = async (u) => u;
export const notAsync = (u) => u;
export function sync() {}`)
    ).toEqual(["a", "b", "c", "d"]);
    // The byte layer itself is detected (the scan can see a real match).
    expect(flagged).toContain("services/media-copy/acquire-media-bytes.ts");
    // An ALIASED import plus a store is caught, and so is a namespace import.
    const aliased = `import { fetchGuardedBytes as grab } from "../media-copy/remote-fetch.js";
      const got = await grab(url, opts);
      await storeDocumentFromBuffer({ buffer: got.bytes });`;
    const namespaced = `import * as rf from "../media-copy/fetch-video.js";
      await rf.fetchExternalVideoToSink(url, sink, opts);
      await storage.uploadStream(key, body, {});`;
    expect(flags(aliased)).toBe(true);
    expect(flags(namespaced)).toBe(true);
    // Neither half alone, a type-only import, or a commented mention is a match.
    expect(flags(`await storeDocumentFromBuffer({});`)).toBe(false);
    expect(
      flags(`import type { RemoteFetchFailure } from "./remote-fetch.js";
        await storeDocumentFromBuffer({});`)
    ).toBe(false);
    expect(
      flags(`// fetchGuardedBytes then storeDocumentFromBuffer
        const x = 1;`)
    ).toBe(false);
  });

  it("the flagged set is the door plus the baseline, nothing else", () => {
    const allowed = new Set([...DOOR, ...BASELINE]);
    expect(
      flagged.filter((f) => !allowed.has(f)),
      "These files fetch outside media AND store them on their own. Hand the URL (or the bytes) to `holdExternalMedia` (services/media-copy/hold-external-media.ts) instead: it is the one door (design a16285af)."
    ).toEqual([]);
    for (const door of DOOR) expect(flagged).toContain(door);
  });

  it("the baseline only shrinks: every entry still fetches and stores", () => {
    expect(
      BASELINE.filter((f) => !flagged.includes(f)),
      "These baseline files no longer fetch and store on their own: remove them from BASELINE."
    ).toEqual([]);
  });
});
