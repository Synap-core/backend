/**
 * A TEMPLATE UPDATE LOSES NO EDIT (level 3 of the templates' proof, pod
 * document 7e26ea14-a795-4f32-b34b-ef398b6d8288).
 *
 * One pod, the REAL schema (every migration, on PGlite), the real doors:
 *   0. an install and a first start: the system types, the conversions, the
 *      startup hooks, all of them, in the order of `deploy/docker-compose.yml`
 *      (`backend-migrate`) and `apps/api/src/index.ts`;
 *   1. install each template as it is published today (`live`);
 *   2. make every edit of `template-edits/edits.ts` on its space;
 *   3. the catalog moves to the new version (`next`) and the pod STARTS
 *      (the same start again): nobody accepted anything;
 *   4. a person accepts the update with nothing ticked (`applyPackageUpdate`).
 * After 3 and after 4: every edit is still there. After 3, the space gained
 * nothing but new types and new fields. After both, nobody can read more.
 *
 * A row marked `red` must be red (see `edits.ts`): an unexpected green fails.
 *
 * Stubbed: the network, the job queue, realtime and side-effect fan-out.
 * NOT covered: connectors, skills and cells a template needs (left out of the
 * fixtures), the doors that make the edits (written on the rows), a
 * concurrent start, and an older pod's data.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  type Client = {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  };
  const state = {
    client: null as null | Client,
    module: null as null | Promise<Record<string, unknown>>,
    clientPgModule(): Promise<Record<string, unknown>> {
      state.module ??= (async () => {
        const { PGlite } = await import("@electric-sql/pglite");
        const { pgcrypto } =
          await import("@electric-sql/pglite/contrib/pgcrypto");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite({ extensions: { pgcrypto } });
        state.client = client as unknown as Client;
        const db = drizzle(client, { schema });
        return {
          db,
          sql: postgresTag(state.client),
          getDb: async () => db,
          setCurrentUser: async () => undefined,
          clearCurrentUser: async () => undefined,
          closeDatabase: async () => undefined,
        };
      })();
      return state.module;
    },
  };

  /** The part of postgres.js the pod uses: the tag, `unsafe`, `reserve`. */
  function postgresTag(client: Client) {
    type Piece = { strings: readonly string[]; values: unknown[] };
    const isPiece = (v: unknown): v is Piece =>
      !!v && typeof v === "object" && "strings" in v && "values" in v;
    const flatten = (p: Piece, params: unknown[]): string =>
      p.strings
        .map((text, i) => {
          if (i >= p.values.length) return text;
          const v = p.values[i];
          if (isPiece(v)) return text + flatten(v, params);
          params.push(v === undefined ? null : v);
          return `${text}$${params.length}`;
        })
        .join("");
    const run = async (text: string, params: unknown[]) => {
      const result = (await client.query(text, params)) as {
        rows: unknown[];
        affectedRows?: number;
      };
      // postgres.js: `count` is the rows returned, or the rows written.
      return Object.assign(result.rows, {
        count: result.rows.length || (result.affectedRows ?? 0),
      });
    };
    const tag = (first: unknown, ...values: unknown[]) => {
      if (!Array.isArray(first) || !("raw" in first)) {
        // sql(["a","b"]): the list form.
        const list = Array.isArray(first) ? first : [first];
        return {
          strings: ["(", ...list.slice(1).map(() => ","), ")"],
          values: list,
        };
      }
      const piece: Piece = { strings: first as string[], values };
      return {
        ...piece,
        then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => {
          const params: unknown[] = [];
          return run(flatten(piece, params), params).then(ok, ko);
        },
      };
    };
    const full = Object.assign(tag, {
      unsafe: (text: string, params?: unknown[]) => run(text, params ?? []),
      json: (v: unknown) => JSON.stringify(v),
      array: (v: unknown) => v,
      begin: async (fn: (t: unknown) => Promise<unknown>) => {
        await client.exec("BEGIN");
        try {
          const out = await fn(full);
          await client.exec("COMMIT");
          return out;
        } catch (err) {
          await client.exec("ROLLBACK");
          throw err;
        }
      },
      reserve: async () => Object.assign(tag, { release: () => undefined }),
    });
    return full;
  }
  return state;
});

vi.mock("../../../../packages/database/dist/client-pg.js", () =>
  h.clientPgModule()
);
vi.mock("../../../../packages/database/src/client-pg.js", () =>
  h.clientPgModule()
);
vi.mock("@synap/api", () => import("../../../../packages/api/src/index.js"));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
// The queue itself: every worker's `getBoss` is this one.
vi.mock("../../../../packages/events/dist/boss.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () =>
    new Proxy(
      {},
      { get: (_t, k) => (k === "then" ? undefined : async () => null) }
    ),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
vi.mock(
  "../../../../packages/api/src/utils/chat-realtime-broadcast.js",
  () => ({
    emitChatEvent: () => undefined,
  })
);

import {
  CONVERSION_MANIFEST,
  db,
  ensureSystemProfiles,
  ProfileRepository,
  runConversions,
  sql as podSql,
} from "@synap/database";
import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { runStartupHooks } from "../startup-hooks.js";
import { BOOT_CONVERSION_OPTIONS } from "./boot-status.js";
import { installTemplateFromCatalog } from "../../../../packages/api/src/routers/workspaces.js";
import { applyPackageUpdate } from "../../../../packages/api/src/services/package-updates/apply.js";
import { listInstalledPackages } from "../../../../packages/api/src/services/package-updates/standing.js";
import type { Context } from "../../../../packages/api/src/types/context.js";
import { ROWS, WHOLE_SPACE_RED, type EditRow } from "./template-edits/edits.js";
import {
  beyondTypesAndFields,
  changes,
  knownTypes,
  make,
  photograph,
  say,
  see,
  stable,
  templateBody,
  wider,
  type Query,
  type Space,
} from "./template-edits/harness.js";

const OWNER = randomUUID();
const q: Query = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const TEMPLATES = [...new Set(ROWS.map((r) => r.template))];
/** With what each one requires, first. */
const NEEDED = (() => {
  const out: string[] = [];
  const add = (slug: string) => {
    if (out.includes(slug)) return;
    const deps = (templateBody(slug, "live").dependencies ?? []) as Array<{
      slug: string;
    }>;
    deps.forEach((d) => add(d.slug));
    out.push(slug);
  };
  TEMPLATES.forEach(add);
  return out;
})();

/** The real schema. PGlite has no `vector`: that column type reads as text. */
async function migrate(): Promise<void> {
  const dir = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../packages/database/migrations"
  );
  for (const file of readdirSync(dir).sort()) {
    if (!/^\d{4}.*\.sql$/.test(file)) continue;
    const sql = readFileSync(join(dir, file), "utf8")
      .replace(/\bCONCURRENTLY\b/gi, "")
      .replace(/CREATE EXTENSION[^;]*vector[^;]*;/gi, "")
      .replace(/(?<![\w"])vector\s*\(\d+\)/gi, "text")
      .replace(/CREATE INDEX[^;]*USING\s+(hnsw|ivfflat)[^;]*;/gi, "");
    try {
      await h.client!.exec(sql);
    } catch (err) {
      throw new Error(`migration ${file}: ${(err as Error).message}`);
    }
  }
}

/** One pod start, in the order `index.ts` runs it. */
async function start(): Promise<void> {
  const summary = await runConversions(
    podSql,
    CONVERSION_MANIFEST,
    BOOT_CONVERSION_OPTIONS
  );
  for (const f of summary.results.filter((x) => x.status === "error")) {
    // As a real start: a fatal one stops it, an advisory one is said.
    if ((f.severity ?? "fatal") === "fatal")
      throw new Error(`conversion ${f.opKey}: ${f.error}`);
    notes.push(`start: advisory conversion ${f.opKey}: ${f.error}`);
  }
  await runStartupHooks();
}

async function catalogServes(which: "live" | "next"): Promise<void> {
  for (const slug of NEEDED) {
    const body = templateBody(slug, which);
    await q(
      `delete from cp_catalog_cache where kind = 'template' and slug = $1`,
      [slug]
    );
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, version, definition)
       values ($1,'template',$2,$3,$4,$5::jsonb)`,
      [
        officialCatalogUrl(),
        slug,
        String(body.workspaceName),
        which,
        JSON.stringify(body),
      ]
    );
  }
}

const spaces = new Map<string, Space>();
type Moment = "start" | "update";
interface Seen {
  edit?: string;
  moment: Moment;
  kept: boolean;
  was?: string;
  now?: string;
}
const seen = new Map<EditRow, Partial<Record<Moment, Seen>>>();
const refused = new Map<EditRow, string>();
const whole = new Map<
  string,
  { beyond: string[]; widerAtStart: string[]; widerAtUpdate: string[] }
>();
const notes: string[] = [];

async function lookAt(
  moment: Moment,
  wanted: Map<EditRow, string>
): Promise<void> {
  for (const [row, was] of wanted) {
    const now = stable(await see(spaces.get(row.template)!, row.edit));
    seen.set(row, {
      ...seen.get(row),
      [moment]: { moment, kept: now === was, was, now },
    });
  }
}

beforeAll(async () => {
  // Nothing outside answers: a start and an update must not depend on it.
  vi.stubGlobal("fetch", async () => {
    throw new Error("no network in this test");
  });
  await h.clientPgModule();
  await migrate();
  await q(
    `insert into users (id, email, name) values ($1, 'o@x.test', 'Ada')`,
    [OWNER]
  );
  const podAdmin = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1,'Pod Admin',$2,'pod-admin','{}'::jsonb)`,
    [podAdmin, OWNER]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [podAdmin, OWNER]
  );

  // 0. The install and the first start: what a pod holds before any template.
  await ensureSystemProfiles();
  await start();

  // 1. Install what is published today.
  await catalogServes("live");
  for (const slug of NEEDED) {
    const reply = await installTemplateFromCatalog({ userId: OWNER }, { slug });
    if (reply.warning) notes.push(`install ${slug}: ${reply.warning}`);
    const profiles = new ProfileRepository(db as never);
    spaces.set(slug, {
      q,
      id: reply.workspaceId,
      owner: OWNER,
      retireType: (id) => profiles.delete(id),
    });
  }

  // 2. The person's edits, all on the same used pod.
  const wanted = new Map<EditRow, string>();
  for (const row of ROWS) {
    const space = spaces.get(row.template)!;
    try {
      await make(space, row.edit);
      wanted.set(row, stable(await see(space, row.edit)));
    } catch (err) {
      refused.set(row, (err as Error).message);
    }
  }
  const photos = async () => {
    const out = new Map<string, Map<string, string>>();
    for (const slug of TEMPLATES)
      out.set(slug, await photograph(spaces.get(slug)!));
    return out;
  };
  const known = await knownTypes(q);
  const edited = await photos();

  // 3. The catalog moved; the pod starts.
  await catalogServes("next");
  await start();
  await lookAt("start", wanted);
  const started = await photos();

  // 4. A person accepts, with nothing ticked.
  const ctx = {
    db,
    authenticated: true,
    userId: OWNER,
  } as unknown as Context;
  for (const slug of NEEDED) {
    const pkg = (await listInstalledPackages()).find(
      (p) => p.kind === "workspace" && p.slug === slug
    );
    if (pkg?.hasUpdate !== true) {
      notes.push(`update ${slug}: none offered after the start`);
      await installTemplateFromCatalog(
        { userId: OWNER },
        { slug, workspaceId: spaces.get(slug)!.id }
      );
      continue;
    }
    const reply = await applyPackageUpdate(ctx, {
      slug,
      expectedVersion: pkg.latestVersion!,
    });
    const warning = (reply as { warning?: string }).warning;
    if (warning) notes.push(`update ${slug}: ${warning}`);
  }
  await lookAt("update", wanted);
  const updated = await photos();

  for (const slug of TEMPLATES)
    whole.set(slug, {
      beyond: beyondTypesAndFields(
        changes(edited.get(slug)!, started.get(slug)!),
        known
      ),
      widerAtStart: wider(edited.get(slug)!, started.get(slug)!, known),
      widerAtUpdate: wider(edited.get(slug)!, updated.get(slug)!, known),
    });
  report();
}, 600_000);

/** The table a person reads, in the log and in a file beside it. */
function report(): void {
  const word = (s: Seen | undefined, mark: string | undefined) =>
    !s ? "?" : `${s.kept ? "kept" : "LOST"}${mark ? ` [${mark}]` : ""}`;
  const lines = [
    "| Template | Edit | After a start | After the update |",
    "|---|---|---|---|",
    ...ROWS.map((row) => {
      const s = seen.get(row);
      return refused.has(row)
        ? `| ${row.template} | ${say(row.edit)} | NOT MADE: ${refused.get(row)} | |`
        : `| ${row.template} | ${say(row.edit)} | ${word(s?.start, row.red?.start)} | ${word(s?.update, row.red?.update)} |`;
    }),
    "",
    ...[...whole].flatMap(([slug, w]) => [
      `## ${slug}: what the start changed beyond new types and fields (${w.beyond.length})`,
      ...w.beyond,
      `## ${slug}: read by more people after the start`,
      ...w.widerAtStart,
      `## ${slug}: read by more people after the update`,
      ...w.widerAtUpdate,
    ]),
    "",
    "## Notes",
    ...notes,
  ];
  const text = lines.join("\n");
  const file =
    process.env.TEMPLATE_EDITS_REPORT ?? join(tmpdir(), "template-edits.md");
  try {
    writeFileSync(file, text);
  } catch {
    // The log below carries it too.
  }
  process.stdout.write(`\nTEMPLATE-EDITS-REPORT\n${text}\nEND-REPORT\n`);
}

/** Red while marked; green when not. */
function judge(ok: boolean, mark: string | undefined, detail: string): void {
  if (mark)
    expect(
      ok,
      `This now holds: remove its mark "${mark}" from template-edits/edits.ts.`
    ).toBe(false);
  else expect(ok, detail).toBe(true);
}

describe.each(TEMPLATES)("%s: a person's edits", (slug) => {
  describe.each(ROWS.filter((r) => r.template === slug))(
    "$edit.do $edit",
    (row) => {
      it("was made", () => {
        expect(refused.get(row)).toBeUndefined();
      });
      it.each(["start", "update"] as const)(
        "is kept after the %s",
        (moment) => {
          const s = seen.get(row)?.[moment];
          expect(s, "the edit was not made").toBeDefined();
          judge(
            s!.kept,
            row.red?.[moment],
            `${say(row.edit)}: ${s!.was} → ${s!.now}`
          );
        }
      );
    }
  );

  it("a start adds only new types and new fields", () => {
    const { beyond } = whole.get(slug)!;
    judge(
      beyond.length === 0,
      WHOLE_SPACE_RED[slug]?.startAddsOnlyTypesAndFields,
      beyond.join("\n")
    );
  });

  it("nobody can read more, after the start nor after the update", () => {
    const { widerAtStart, widerAtUpdate } = whole.get(slug)!;
    judge(
      widerAtStart.length + widerAtUpdate.length === 0,
      WHOLE_SPACE_RED[slug]?.accessNeverWider,
      [...widerAtStart, ...widerAtUpdate].join("\n")
    );
  });
});
