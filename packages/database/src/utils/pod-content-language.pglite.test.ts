/**
 * The pod's content language (language packs, W2a) on PGlite with every
 * table: its one reader, its one-time claim, and the fresh pod's general
 * space, which takes it.
 *
 * Rows, each ruling out a wrong outcome:
 *  - never set, or set to a language the pod does not speak: English (rules
 *    out an older pod whose names change before its owner chooses, D2);
 *  - the claim sets it only while unset (rules out a boot that overwrites
 *    the language a person chose);
 *  - a fresh pod whose owner reads French: the pod's language becomes French
 *    and its general space is "Général";
 *  - a pod already set to English, owner French: "General", still English
 *    (rules out the space name following the owner instead of the pod);
 *  - a pod that already held a domain space: nothing is written.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import {
  claimPodContentLanguage,
  contentLanguageOf,
  readPodContentLanguage,
} from "./pod-content-language.js";
import { ensureGeneralSpace } from "./ensure-general-space.js";
import { pgliteAllTablesDdl } from "../../../api/src/__tests__/pglite-ddl.js";

const q = async <T = any>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const OWNER = randomUUID();
const db = () => h.db as never;
const stored = async () =>
  (
    await q<{ settings: Record<string, unknown> }>(
      `select settings from pod_settings`
    )
  ).map((r) => r.settings.contentLanguage);
const spaceNames = async () =>
  (await q<{ name: string }>(`select name from workspaces order by name`)).map(
    (r) => r.name
  );
const owner = (locale: string | null) =>
  q(
    `insert into users (id, email, name, locale) values ($1, 'o@x.test', 'O', $2)`,
    [OWNER, locale]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

beforeEach(async () => {
  await q(`delete from workspace_members`);
  await q(`delete from workspaces`);
  await q(`delete from pod_settings`);
  await q(`delete from users`);
});

describe("the pod's content language", () => {
  it("reads English when never set, or set to a language the pod does not speak", async () => {
    expect(await readPodContentLanguage(db())).toBe("en");
    await q(
      `insert into pod_settings (settings) values ('{"contentLanguage":"de"}'::jsonb)`
    );
    expect(await readPodContentLanguage(db())).toBe("en");
    expect(contentLanguageOf({ contentLanguage: "fr" })).toBe("fr");
    expect(contentLanguageOf(null)).toBe("en");
  });

  it("the claim sets it once: a language already chosen is kept", async () => {
    expect(await claimPodContentLanguage(db(), "fr")).toBe("fr");
    expect(await claimPodContentLanguage(db(), "en")).toBe("fr");
    expect(await stored()).toEqual(["fr"]);
  });

  it("a fresh pod takes its French owner's language, and its general space is Général", async () => {
    await owner("fr-FR");
    await ensureGeneralSpace(db(), { ownerId: OWNER });
    expect(await stored()).toEqual(["fr"]);
    expect(await readPodContentLanguage(db())).toBe("fr");
    expect(await spaceNames()).toEqual(["Général"]);
  });

  it("the space follows the pod's language, not its owner's", async () => {
    await owner("fr");
    await q(
      `insert into pod_settings (settings) values ('{"contentLanguage":"en"}'::jsonb)`
    );
    await ensureGeneralSpace(db(), { ownerId: OWNER });
    expect(await spaceNames()).toEqual(["General"]);
    expect(await stored()).toEqual(["en"]);
  });

  it("a pod that already held a domain space: no space, no language written", async () => {
    await owner("fr");
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
       values ($1, 'Sales', $2, '{}'::jsonb, now(), now())`,
      [randomUUID(), OWNER]
    );
    expect((await ensureGeneralSpace(db(), { ownerId: OWNER })).created).toBe(
      false
    );
    expect(await stored()).toEqual([]);
  });
});
