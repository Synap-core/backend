/**
 * REAL-POSTGRES (PGlite) test for the link-document Home conversion
 * (`h3.surfaces.scope-home-link`, `foldAnchorsIntoAttachments` source
 * `scope-home-link`; lane H3 follow-up, founder 9 Dec 2026), driven through
 * the REAL manifest entry and `runConversions`.
 *
 * A space whose start page (`settings.layout.primarySurface`) is a website or
 * an app, and that has no live Home attached, gets a LINK DOCUMENT attached in
 * its `detail` slot. Each fixture rules a wrong rule out:
 *   - WA a website (with a pod app) and a title: the document is a reference
 *     document (address, no bytes) carrying `podAppClientId`;
 *   - WB an EXTERNAL app: url, `appId` and `rendererType: external` kept;
 *   - WC a NATIVE app (no url): stored as `synap://app/<appId>`, `appId` and
 *     `rendererType: native` kept (rules out "a native app is dropped");
 *   - WD a website mirror AND an attached view Home: untouched (rules out
 *     "the mirror overwrites the Home someone chose");
 *   - WE a website mirror and a detail edge to a view that no longer exists:
 *     no LIVE Home, so the link is the Home (rules out "any edge counts");
 *   - WF a view start page: not this op's business (scope-home moves it);
 *   - WG a website with no address and WH an external app with no url: not
 *     moved, COUNTED.
 * Then: one `home.migrated` event per moved space naming the mirror it read,
 * the mirrors untouched, the dry run counts equal the apply's and write
 * nothing, and running the op AGAIN (ledger cleared) writes nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { LIFECYCLE_PROJECTION_TEST_SCHEMA } from "./lifecycle-projection-test-schema.js";
import { ATTACHMENT_FOLD_TEST_SCHEMA } from "./attachment-fold-test-schema.js";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "postgres";
import { runConversions } from "./engine.js";
import type { RunOptions, RunSummary } from "./engine.js";
import { CONVERSION_MANIFEST } from "./manifest.js";
import { selectManifestOps } from "./select.js";

class Frag {
  constructor(
    readonly strings: readonly string[],
    readonly values: unknown[]
  ) {}
}

function flatten(frag: Frag): { text: string; params: unknown[] } {
  let text = "";
  const params: unknown[] = [];
  const walk = (strings: readonly string[], values: unknown[]) => {
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) {
        const v = values[i];
        if (v instanceof Frag) walk(v.strings, v.values);
        else {
          params.push(v);
          text += "$" + params.length;
        }
      }
    }
  };
  walk(frag.strings, frag.values);
  return { text, params };
}

function makePgliteSql(db: PGlite): Sql {
  const exec = async (text: string, params: unknown[]) => {
    const res = await db.query(text, params);
    const rows: any = res.rows ?? [];
    rows.count = (res as any).affectedRows ?? 0;
    return rows;
  };
  const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const frag: any = new Frag(strings as unknown as string[], values);
    frag.then = (resolve: any, reject: any) => {
      const { text, params } = flatten(frag);
      return exec(text, params).then(resolve, reject);
    };
    return frag;
  };
  sql.begin = async (fn: (tx: Sql) => Promise<unknown>) => {
    await exec("BEGIN", []);
    try {
      const r = await fn(sql);
      await exec("COMMIT", []);
      return r;
    } catch (e) {
      await exec("ROLLBACK", []);
      throw e;
    }
  };
  return sql as Sql;
}

const SCHEMA = `
CREATE TABLE profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  is_active boolean DEFAULT true
);
`;

const KEYS = ["h3.surfaces.scope-home-link"];
const USER = "user-1";
const id = (n: number) =>
  `10000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [WA, WB, WC, WD, WE, WF, WG, WH, WI, WJ, WK, WL, WM] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
].map(id);
// Projects whose url / external-app home binding `scope-home` revoked.
const pid = (n: number) =>
  `20000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [PA, PB, PC, PD, PE, PF] = [1, 2, 3, 4, 5, 6].map(pid);
const V1 = "30000000-0000-4000-8000-000000000001";
const V_GONE = "30000000-0000-4000-8000-0000000000ff";

let db: PGlite;
let sql: Sql;
const q = async (text: string, params: unknown[] = []) =>
  (await db.query(text, params)).rows as any[];
const startPage = (ref: object) =>
  JSON.stringify({ layout: { primarySurface: ref } });

const MIRRORS: Record<string, object> = {
  [WA]: {
    kind: "url",
    url: "https://crm.example.com",
    title: "CRM",
    podApp: { clientId: "https://crm.example.com/client.json" },
  },
  [WB]: {
    kind: "app",
    appId: "crm",
    rendererType: "external",
    url: "https://crm.synap.live",
  },
  [WC]: { kind: "app", appId: "dashboard", rendererType: "native" },
  [WD]: { kind: "url", url: "https://kept.example.com" },
  [WE]: { kind: "url", url: "https://dangling.example.com" },
  [WF]: { kind: "view", viewId: V1 },
  [WG]: { kind: "url", url: "" },
  [WH]: { kind: "app", appId: "broken", rendererType: "external" },
  // Not a web address, or one that carries credentials: never stored as a Home.
  [WI]: { kind: "url", url: "javascript:alert(1)" },
  [WJ]: { kind: "url", url: "https://user:secret@evil.example.com/" },
  [WK]: {
    kind: "app",
    appId: "leaky",
    rendererType: "external",
    url: "https://admin:pw@crm.example.com",
  },
  // Case-insensitive scheme moves; an `@` outside the authority is no credential.
  [WL]: { kind: "url", url: "HTTPS://Upper.example.com/x" },
  [WM]: { kind: "url", url: "https://ok.example.com/p?mail=a@b.c" },
};

/** What `scope-home` recorded when it revoked a project's home bindings. */
const DROPPED: Record<string, { opKey?: string; dropped: object[] }> = {
  [PA]: {
    dropped: [
      {
        source: "binding",
        bindingId: "b-a",
        scope: "project",
        ref: { kind: "url", url: "https://proj.example.com", title: "Site" },
      },
    ],
  },
  // Two pointers: the workspace-scope one wins over the project-scope one.
  [PB]: {
    dropped: [
      {
        source: "binding",
        bindingId: "b-b1",
        scope: "project",
        ref: { kind: "url", url: "https://loser.example.com" },
      },
      {
        source: "binding",
        bindingId: "b-b2",
        scope: "workspace",
        ref: {
          kind: "external-app",
          appId: "pm",
          url: "https://pm.example.com",
        },
      },
    ],
  },
  // A bad address: not moved, counted.
  [PC]: {
    dropped: [
      {
        source: "binding",
        bindingId: "b-c",
        scope: "project",
        ref: { kind: "url", url: "javascript:alert(1)" },
      },
    ],
  },
  // Already has a live Home: untouched.
  [PD]: {
    dropped: [
      {
        source: "binding",
        bindingId: "b-d",
        scope: "project",
        ref: { kind: "url", url: "https://already.example.com" },
      },
    ],
  },
  // Revoked by something else (another op): never brought back.
  [PE]: {
    opKey: "some.other.op",
    dropped: [
      {
        source: "binding",
        bindingId: "b-e",
        scope: "project",
        ref: { kind: "url", url: "https://by-hand.example.com" },
      },
    ],
  },
  // A project with no space: the link document is the person's own.
  [PF]: {
    dropped: [
      {
        source: "binding",
        bindingId: "b-f",
        scope: "project",
        ref: { kind: "url", url: "https://nospace.example.com" },
      },
    ],
  },
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    SCHEMA + LIFECYCLE_PROJECTION_TEST_SCHEMA + ATTACHMENT_FOLD_TEST_SCHEMA
  );
  sql = makePgliteSql(db);
  await q(`INSERT INTO views (id) VALUES ($1)`, [V1]);
  for (const [w, ref] of Object.entries(MIRRORS)) {
    await q(
      `INSERT INTO workspaces (id, owner_id, settings) VALUES ($1::uuid, $2::text, $3::jsonb)`,
      [w, USER, startPage(ref)]
    );
  }
  for (const [p, d] of Object.entries(DROPPED)) {
    await q(
      `INSERT INTO projects (id, user_id, workspace_id) VALUES ($1::uuid, $2::text, $3::uuid)`,
      [p, USER, p === PF ? null : WA]
    );
    await q(
      `INSERT INTO events (type, subject_id, subject_type, data, user_id) VALUES ('home.migrated', $1, 'project', $2::jsonb, 'system')`,
      [
        p,
        JSON.stringify({
          opKey: d.opKey ?? "h3.surfaces.scope-home",
          dropped: d.dropped,
        }),
      ]
    );
  }
  await q(
    `INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
     VALUES ($1::uuid, 'project', $2, 'view', $3::text, 'attaches', '{"position":0,"slot":"detail"}'::jsonb, $4::text)`,
    [WA, PD, V1, USER]
  );
  // WD already has a Home attached; WE's detail edge names a deleted view.
  await q(
    `INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by) VALUES
      ($1::text::uuid, 'workspace', $1::text, 'view', $2::text, 'attaches', '{"position":0,"slot":"detail"}'::jsonb, $5::text),
      ($3::text::uuid, 'workspace', $3::text, 'view', $4::text, 'attaches', '{"position":0,"slot":"detail"}'::jsonb, $5::text)`,
    [WD, V1, WE, V_GONE, USER]
  );
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const errorsOf = (s: RunSummary) =>
  s.results.filter((r) => r.error).map((r) => `${r.opKey}: ${r.error}`);
const run = (options: RunOptions) =>
  runConversions(sql, selectManifestOps(CONVERSION_MANIFEST, KEYS), options);
const countsOf = (s: RunSummary) =>
  Object.fromEntries(s.results.map((r) => [r.opKey, r.counts]));
const linkDocs = () =>
  q(
    `SELECT id, title, type, storage_url, storage_key, workspace_id, metadata FROM documents
     WHERE metadata->>'homeLink' = 'true' ORDER BY metadata->'homeAnchor'->>'id'`
  );
const homeEdges = () =>
  q(
    `SELECT from_id, to_type, to_id, metadata FROM links
     WHERE link_type = 'attaches' AND from_type = 'workspace' AND metadata->>'slot' = 'detail'
     ORDER BY from_id`
  );
const events = () =>
  q(
    `SELECT subject_id, data FROM events WHERE type = 'home.migrated' AND data->>'opKey' = '${KEYS[0]}' ORDER BY subject_id`
  );

// Moved: WA WB WC WE WL WM (spaces) + PA PB PF (projects). Kept: WG WH WI WJ WK
// (spaces) + PC (a project).
const EXPECTED = {
  "h3.surfaces.scope-home-link": { attachmentsCreated: 9, anchorsKept: 6 },
};

describe("h3.surfaces.scope-home-link: a website or app start page becomes a link-document Home", () => {
  it("moves only the spaces with no live Home, keeps what the pointer says, logs, and is idempotent", async () => {
    const preview = await run({ dryRun: true, destructiveTail: false });
    expect(errorsOf(preview), errorsOf(preview).join("\n")).toEqual([]);
    expect(countsOf(preview)).toMatchObject(EXPECTED);
    expect(await linkDocs()).toEqual([]); // the dry run wrote nothing
    expect(await homeEdges()).toHaveLength(2);
    expect(
      await q(`SELECT id FROM links WHERE from_type = 'project'`)
    ).toHaveLength(1); // PD's own Home

    const applied = await run({ dryRun: false, destructiveTail: false });
    expect(errorsOf(applied), errorsOf(applied).join("\n")).toEqual([]);
    expect(countsOf(applied)).toMatchObject(EXPECTED);

    const docs = await linkDocs();
    expect(docs).toHaveLength(9);
    const docOf = (w: string) =>
      docs.find((d) => d.metadata.homeAnchor.id === w);
    // WA: a reference document (address, no bytes), title and pod app kept.
    expect(docOf(WA)).toMatchObject({
      title: "CRM",
      type: "markdown",
      storage_url: "https://crm.example.com",
      storage_key: null,
      workspace_id: WA,
      metadata: {
        external: true,
        homeLink: true,
        podAppClientId: "https://crm.example.com/client.json",
      },
    });
    expect(docOf(WA)!.metadata.appId).toBeUndefined();
    expect(docOf(WA)!.metadata.rendererType).toBeUndefined();
    // WB: the external app keeps appId, rendererType and its url.
    expect(docOf(WB)).toMatchObject({
      title: "crm",
      storage_url: "https://crm.synap.live",
      metadata: { appId: "crm", rendererType: "external" },
    });
    // WC: the native app keeps its appId under the deep link.
    expect(docOf(WC)).toMatchObject({
      storage_url: "synap://app/dashboard",
      metadata: { appId: "dashboard", rendererType: "native" },
    });
    // WE: no live Home (the edge names a deleted view): the link is the Home.
    expect(docOf(WE)).toMatchObject({
      storage_url: "https://dangling.example.com",
    });
    // WL: the scheme is matched case-insensitively; WM: an `@` in the query is
    // no credential.
    expect(docOf(WL)).toMatchObject({
      storage_url: "HTTPS://Upper.example.com/x",
    });
    expect(docOf(WM)).toMatchObject({
      storage_url: "https://ok.example.com/p?mail=a@b.c",
    });
    // WD (a live Home), WF (a view), WG, WH: no link document. WI (a
    // `javascript:` url), WJ (credentials in the url) and WK (an external app
    // with credentials) are NOT moved (counted as kept).
    for (const w of [WD, WF, WG, WH, WI, WJ, WK])
      expect(docOf(w)).toBeUndefined();
    // Projects: PA a url; PB the workspace-scope external app (not the
    // project-scope loser); PF no space. PC (bad address), PD (a live Home)
    // and PE (revoked by another op) get nothing.
    expect(docOf(PA)).toMatchObject({
      title: "Site",
      storage_url: "https://proj.example.com",
      workspace_id: WA,
      metadata: { homeAnchor: { kind: "project", id: PA } },
    });
    expect(docOf(PB)).toMatchObject({
      title: "pm",
      storage_url: "https://pm.example.com",
      metadata: { appId: "pm", rendererType: "external" },
    });
    expect(docOf(PF)).toMatchObject({
      storage_url: "https://nospace.example.com",
      workspace_id: null,
    });
    for (const p of [PC, PD, PE]) expect(docOf(p)).toBeUndefined();
    const projectEdges = await q(
      `SELECT from_id, to_type, to_id, metadata FROM links
       WHERE link_type = 'attaches' AND from_type = 'project' AND metadata->>'slot' = 'detail'`
    );
    for (const p of [PA, PB, PF]) {
      expect(projectEdges.filter((e) => e.from_id === p)).toEqual([
        expect.objectContaining({
          to_type: "document",
          to_id: docOf(p)!.id,
          metadata: expect.objectContaining({
            migratedFrom: "scope-home-link",
            homeFrom: "binding",
          }),
        }),
      ]);
    }
    expect(projectEdges.filter((e) => e.from_id === PD)).toEqual([
      expect.objectContaining({ to_type: "view", to_id: V1 }),
    ]);

    // Each is attached in the detail slot; WD keeps its view.
    const edges = await homeEdges();
    for (const w of [WA, WB, WC, WE, WL, WM]) {
      expect(
        edges.filter((e) => e.from_id === w && e.to_type === "document")
      ).toEqual([
        expect.objectContaining({
          to_id: docOf(w)!.id,
          metadata: expect.objectContaining({
            slot: "detail",
            migratedFrom: "scope-home-link",
            homeFrom: "start-page",
          }),
        }),
      ]);
    }
    expect(edges.filter((e) => e.from_id === WD)).toEqual([
      expect.objectContaining({ to_type: "view", to_id: V1 }),
    ]);
    expect(edges.filter((e) => e.from_id === WF)).toEqual([]);

    // ONE event per moved space, naming the mirror it read.
    const ev = await events();
    expect(ev.map((e) => e.subject_id)).toEqual(
      [WA, WB, WC, WE, WL, WM, PA, PB, PF].sort()
    );
    const wa = ev.find((e) => e.subject_id === WA)!;
    expect(wa.data).toMatchObject({
      opKey: "h3.surfaces.scope-home-link",
      kept: { type: "document", id: docOf(WA)!.id, from: "start-page" },
      mirror: { source: "start-page", ref: MIRRORS[WA] },
    });

    // The mirrors are untouched.
    for (const [w, ref] of Object.entries(MIRRORS)) {
      const [row] = await q(`SELECT settings FROM workspaces WHERE id = $1`, [
        w,
      ]);
      expect(row.settings.layout.primarySurface).toEqual(ref);
    }

    // Idempotent: the ledger skips a second run, and with it cleared the op
    // finds a live Home everywhere it could write and writes nothing.
    const again = await run({ dryRun: false, destructiveTail: false });
    expect(again.results.map((r) => r.status)).toEqual(["skipped"]);
    await q(`DELETE FROM _conversions WHERE op_key = $1`, [KEYS[0]]);
    const third = await run({ dryRun: false, destructiveTail: false });
    expect(errorsOf(third)).toEqual([]);
    expect(countsOf(third)).toMatchObject({
      "h3.surfaces.scope-home-link": { anchorsKept: 6 },
    });
    expect(countsOf(third)["h3.surfaces.scope-home-link"]).not.toHaveProperty(
      "attachmentsCreated"
    );
    expect(await linkDocs()).toEqual(docs);
    expect(await homeEdges()).toEqual(edges);
    expect(await events()).toHaveLength(9);
  });
});
