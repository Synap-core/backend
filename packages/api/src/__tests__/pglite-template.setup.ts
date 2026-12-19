/**
 * A bare `new PGlite()` boots from a TEMPLATE data dir instead of running
 * `initdb` (vitest setupFiles, packages/api).
 *
 * Why: ~1,100 suites build their own in-memory Postgres with `new PGlite()`.
 * PGlite 0.5 runs `initdb` in WASM on every fresh boot (~0.7-0.9 s measured on
 * a laptop); loading the same freshly-initialised data dir from a tarball
 * (`loadDataDir`) takes ~0.15 s. The template is that tarball: built once per
 * PGlite version (by the first suite that needs it), kept in the OS temp dir,
 * and read by every later suite. Each `new PGlite()` still gets its OWN
 * database (the bytes are copied into its own in-memory filesystem): nothing
 * is shared between suites but the read-only file.
 *
 * Only the no-argument constructor is redirected: `new PGlite(dir)`,
 * `new PGlite({ … })` and `PGlite.create(…)` with options are untouched.
 * The tables a suite stands up (`pglite-ddl.ts`, hand DDL) are not in the
 * template: each suite still runs its own DDL.
 *
 * Off switch: SYNAP_PGLITE_TEMPLATE=0 (every `new PGlite()` runs initdb, as
 * before). Any failure to read or build the template also falls back to that.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { vi } from "vitest";

type PGliteCtor = typeof import("@electric-sql/pglite").PGlite;

/** The installed PGlite's version: the template is only valid for it. */
function pgliteVersion(): string {
  const entry = createRequire(import.meta.url).resolve("@electric-sql/pglite");
  const pkg = JSON.parse(
    readFileSync(join(dirname(entry), "..", "package.json"), "utf8")
  ) as { version: string };
  return pkg.version;
}

/** The template's bytes: read from the temp dir, else built and written once. */
async function templateBytes(
  Base: PGliteCtor
): Promise<Uint8Array<ArrayBuffer>> {
  const key = createHash("sha256")
    .update(`pglite@${pgliteVersion()} initdb-defaults v1`)
    .digest("hex")
    .slice(0, 16);
  const dir = join(tmpdir(), "synap-pglite-template");
  const file = join(dir, `${key}.tar`);
  // A short file is a broken one (the write is renamed into place whole, so
  // this is belt and braces): rebuild it.
  if (existsSync(file) && statSync(file).size > 1_000_000) {
    return new Uint8Array(readFileSync(file));
  }
  const pg = new Base();
  await pg.waitReady;
  const bytes = new Uint8Array(
    await (await pg.dumpDataDir("none")).arrayBuffer()
  );
  await pg.close();
  mkdirSync(dir, { recursive: true });
  // Suites in parallel workers may build it at the same time: each writes its
  // own temp file and renames it into place (atomic), the content is the same.
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
  return bytes;
}

// BENCH-INSTRUMENTED COPY (lane nonce commits only; never in a PR): the
// subclass is always installed, SYNAP_PGLITE_TEMPLATE only picks the source,
// and every bare boot's time-to-ready is appended to packages/api/.pglboot.log.
import { appendFileSync } from "node:fs";
import { expect } from "vitest";
const benchLog = (line: string) => {
  let file = "?";
  try {
    file = (expect.getState().testPath ?? "?").replace(/.*packages\/api\//, "");
  } catch {}
  appendFileSync(join(process.cwd(), ".pglboot.log"), `${file} ${line}\n`);
};

vi.mock("@electric-sql/pglite", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@electric-sql/pglite")>();
  const on = process.env.SYNAP_PGLITE_TEMPLATE !== "0";
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  if (on) {
    const t0 = performance.now();
    try {
      bytes = await templateBytes(actual.PGlite);
    } catch {
      bytes = null;
    }
    benchLog(`TPLREAD ms=${Math.round(performance.now() - t0)}`);
  }
  const Base = actual.PGlite;
  class PGlite extends Base {
    constructor(...args: ConstructorParameters<PGliteCtor>) {
      const bare = args.every((a) => a === undefined);
      const t0 = performance.now();
      if (bare && bytes) {
        super({ loadDataDir: new Blob([bytes]) });
      } else {
        super(...args);
      }
      if (bare) {
        void this.waitReady.then(() =>
          benchLog(`BOOT template=${bytes ? 1 : 0} ms=${Math.round(performance.now() - t0)}`)
        );
      }
    }
  }
  return { ...actual, PGlite };
});
