/**
 * The edits trial's operations: how each edit is made, and what is looked at
 * to say it is still there. The edits are data (`edits.ts`); this is the only
 * code they need.
 *
 * Each edit is written on the rows, in the end state its own door leaves
 * (a board is deleted, a field's definition is deleted, a type is retired
 * through its repository, a role's grant row is removed). It does not test
 * those doors.
 */
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

type Json = Record<string, unknown>;
export type Query = <T = Json>(sql: string, params?: unknown[]) => Promise<T[]>;

export type Edit =
  | {
      do: "relabelState";
      kind: string;
      field: string;
      state: string;
      to: string;
    }
  | {
      do: "addState";
      kind: string;
      field: string;
      state: string;
      label: string;
      category: string;
      /** Left out: at the end. */
      before?: string;
    }
  /** Anything else of a state: its category, its colour. */
  | { do: "editState"; kind: string; field: string; state: string; set: Json }
  | { do: "removeState"; kind: string; field: string; state: string }
  | { do: "removeBoard"; board: string }
  | { do: "renameBoard"; board: string; to: string }
  | { do: "removeMenuItem"; item: string }
  /** `shows` is the board, or the widget type, the block shows. */
  | { do: "removeHomeBlock"; shows: string }
  | { do: "editHomeBlock"; shows: string; set: Json }
  | { do: "renameField"; kind: string; field: string; to: string }
  | { do: "renameType"; kind: string; to: string }
  /** A record the template put there. */
  | { do: "renameRecord"; title: string; to: string }
  | { do: "deleteRecord"; title: string }
  | { do: "deleteField"; kind: string; field: string }
  | { do: "addField"; kind: string; field: string; label: string }
  | { do: "deleteType"; kind: string }
  | { do: "editPlaybook"; playbook: string; set: Json }
  | { do: "archivePlaybook"; playbook: string }
  /** The person's own playbook of that name, with no template mark on it. */
  | { do: "ownPlaybook"; playbook: string }
  | { do: "editAutomation"; automation: string; set: Json }
  | { do: "renameSpace"; to: string }
  | { do: "setWhoSees"; to: "private" | "members" | "pod_visible" }
  | { do: "takeRoleAway"; role: string };

export interface Space {
  q: Query;
  id: string;
  owner: string;
  /** `ProfileRepository.delete` (the pod remembers a deleted type). */
  retireType: (profileId: string) => Promise<void>;
}

/** `october` and `december`: versions an old pod went through before `live`. */
export type Which = "october" | "december" | "live" | "next";

export function templateBody(slug: string, which: Which): Json {
  const here = dirname(fileURLToPath(import.meta.url));
  return JSON.parse(
    gunzipSync(
      readFileSync(join(here, "fixtures", `${slug}.${which}.json.gz`))
    ).toString("utf8")
  ) as Json;
}

const COLUMNS: Record<string, string> = {
  description: "description",
  goalTemplate: "goal_template",
  status: "status",
  triggerConfig: "trigger_config",
  flowDefinition: "flow_definition",
  stages: "stages",
  params: "params",
};
const columnOf = (key: string): string => {
  const c = COLUMNS[key];
  if (!c) throw new Error(`edits: no column known for "${key}"`);
  return c;
};
const isJsonColumn = (c: string) =>
  ["trigger_config", "flow_definition", "stages", "params"].includes(c);

/** Key order is not kept by jsonb: compare without it. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Json)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "undefined";
}

interface Option extends Json {
  key: string;
  label?: string;
}
interface FieldRow {
  id: string;
  constraints: (Json & { enum?: string[]; enumOptions?: Option[] }) | null;
}

async function kindId(s: Space, slug: string): Promise<string> {
  const rows = await s.q<{ id: string }>(
    `select p.id from profiles p
      where p.slug = $1 and p.is_active
        and (p.workspace_id = $2 or p.workspace_id is null or p.scope in ('shared','system'))
      order by (p.workspace_id = $2) desc nulls last limit 1`,
    [slug, s.id]
  );
  if (!rows[0]) throw new Error(`edits: the space has no type "${slug}"`);
  return rows[0].id;
}

/** The type's own definitions, else the pod-wide one it is linked to. */
async function fieldRows(
  s: Space,
  kind: string,
  field: string
): Promise<FieldRow[]> {
  const own = await s.q<FieldRow>(
    `select d.id, d.constraints from property_defs d
      where d.slug = $1 and d.profile_id in (select id from profiles where slug = $2 and is_active)
        and (d.workspace_id = $3 or d.workspace_id is null)
      order by d.id`,
    [field, kind, s.id]
  );
  if (own.length > 0) return own;
  return s.q<FieldRow>(
    `select d.id, d.constraints from property_defs d
       join profile_properties l on l.property_def_id = d.id
       join profiles p on p.id = l.profile_id
      where d.slug = $1 and p.slug = $2 and p.is_active and d.profile_id is null
      order by d.id`,
    [field, kind]
  );
}

const optionsOf = (r: FieldRow): Option[] =>
  r.constraints?.enumOptions ??
  (r.constraints?.enum ?? []).map((key) => ({ key }));

async function changeStates(
  s: Space,
  e: { kind: string; field: string },
  change: (options: Option[]) => Option[]
): Promise<void> {
  const rows = await fieldRows(s, e.kind, e.field);
  if (rows.length === 0)
    throw new Error(`edits: "${e.kind}" has no field "${e.field}"`);
  for (const r of rows) {
    const next = change(optionsOf(r));
    await s.q(
      `update property_defs set constraints = $2::jsonb where id = $1`,
      [
        r.id,
        JSON.stringify({
          ...r.constraints,
          enum: next.map((o) => o.key),
          enumOptions: next,
        }),
      ]
    );
  }
}
const statesOf = async (s: Space, e: { kind: string; field: string }) =>
  (await fieldRows(s, e.kind, e.field)).map(optionsOf);

const boards = async (s: Space) =>
  (
    await s.q<{ name: string }>(
      `select name from views where workspace_id = $1 order by name, id`,
      [s.id]
    )
  ).map((v) => v.name);

async function settingsOf(s: Space): Promise<Json> {
  const [row] = await s.q<{ settings: Json }>(
    `select settings from workspaces where id = $1`,
    [s.id]
  );
  return row!.settings;
}
async function menuOf(s: Space): Promise<Json[]> {
  const layout = (await settingsOf(s)).layout as Json | undefined;
  return (layout?.sidebarItems as Json[] | undefined) ?? [];
}

interface Block extends Json {
  kind?: string;
  viewId?: string;
  widgetType?: string;
}
async function homeOf(s: Space) {
  const [home] = await s.q<{ id: string; config: Json & { blocks?: Block[] } }>(
    `select id, config from views where workspace_id = $1 and metadata->>'homeScope' = 'workspace' limit 1`,
    [s.id]
  );
  const names = new Map(
    (
      await s.q<{ id: string; name: string }>(
        `select id, name from views where workspace_id = $1`,
        [s.id]
      )
    ).map((v) => [v.id, v.name])
  );
  const shows = (b: Block): string =>
    (b.viewId ? names.get(b.viewId) : undefined) ??
    b.widgetType ??
    String((b as { cellKey?: unknown }).cellKey ?? b.kind);
  return { home, blocks: home?.config.blocks ?? [], shows };
}

async function playbookRow(s: Space, name: string): Promise<Json[]> {
  return s.q(
    `select * from playbooks where name = $1 and (workspace_id = $2 or workspace_id is null) order by created_at, id`,
    [name, s.id]
  );
}
async function automationRow(s: Space, name: string): Promise<Json[]> {
  return s.q(
    `select * from automations where name = $1 and workspace_id = $2 order by created_at, id`,
    [name, s.id]
  );
}

async function setColumns(
  s: Space,
  table: "playbooks" | "automations",
  id: unknown,
  set: Json
): Promise<void> {
  for (const [key, value] of Object.entries(set)) {
    const c = columnOf(key);
    await s.q(
      `update ${table} set ${c} = $2${isJsonColumn(c) ? "::jsonb" : ""} where id = $1`,
      [id, isJsonColumn(c) ? JSON.stringify(value) : value]
    );
  }
}
const pick = (rows: Json[], set: Json) =>
  rows.map((r) =>
    Object.fromEntries(Object.keys(set).map((k) => [k, r[columnOf(k)]]))
  );

function one<T>(rows: T[], what: string): T {
  if (rows.length !== 1)
    throw new Error(`edits: expected one ${what}, found ${rows.length}`);
  return rows[0]!;
}

/** Make the edit. Throws when there is nothing to edit (never a vacuous row). */
export async function make(s: Space, e: Edit): Promise<void> {
  switch (e.do) {
    case "relabelState":
      return changeStates(s, e, (options) => {
        one(
          options.filter((o) => o.key === e.state),
          `state "${e.state}"`
        );
        return options.map((o) =>
          o.key === e.state ? { ...o, label: e.to } : o
        );
      });
    case "addState":
      return changeStates(s, e, (options) => {
        const at = e.before
          ? options.findIndex((o) => o.key === e.before)
          : options.length;
        if (at < 0) throw new Error(`edits: no state "${e.before}"`);
        return [
          ...options.slice(0, at),
          { key: e.state, label: e.label, category: e.category },
          ...options.slice(at),
        ];
      });
    case "editState":
      return changeStates(s, e, (options) => {
        one(
          options.filter((o) => o.key === e.state),
          `state "${e.state}"`
        );
        return options.map((o) => (o.key === e.state ? { ...o, ...e.set } : o));
      });
    case "removeState":
      return changeStates(s, e, (options) => {
        one(
          options.filter((o) => o.key === e.state),
          `state "${e.state}"`
        );
        return options.filter((o) => o.key !== e.state);
      });
    case "removeBoard": {
      const gone = await s.q(
        `delete from views where workspace_id = $1 and name = $2 returning id`,
        [s.id, e.board]
      );
      one(gone, `board "${e.board}"`);
      return;
    }
    case "renameBoard": {
      const done = await s.q(
        `update views set name = $3 where workspace_id = $1 and name = $2 returning id`,
        [s.id, e.board, e.to]
      );
      one(done, `board "${e.board}"`);
      return;
    }
    case "removeMenuItem": {
      const items = await menuOf(s);
      one(
        items.filter((i) => i.label === e.item),
        `menu item "${e.item}"`
      );
      await s.q(
        `update workspaces set settings = jsonb_set(settings, '{layout,sidebarItems}', $2::jsonb) where id = $1`,
        [s.id, JSON.stringify(items.filter((i) => i.label !== e.item))]
      );
      return;
    }
    case "removeHomeBlock": {
      const { home, blocks, shows } = await homeOf(s);
      one(
        blocks.filter((b) => shows(b) === e.shows),
        `Home block showing "${e.shows}"`
      );
      await s.q(`update views set config = $2::jsonb where id = $1`, [
        home!.id,
        JSON.stringify({
          ...home!.config,
          blocks: blocks.filter((b) => shows(b) !== e.shows),
        }),
      ]);
      return;
    }
    case "editHomeBlock": {
      const { home, blocks, shows } = await homeOf(s);
      one(
        blocks.filter((b) => shows(b) === e.shows),
        `Home block showing "${e.shows}"`
      );
      await s.q(`update views set config = $2::jsonb where id = $1`, [
        home!.id,
        JSON.stringify({
          ...home!.config,
          blocks: blocks.map((b) =>
            shows(b) === e.shows ? { ...b, ...e.set } : b
          ),
        }),
      ]);
      return;
    }
    case "renameField": {
      const done = await s.q(
        `update property_defs set ui_hints = coalesce(ui_hints, '{}'::jsonb) || jsonb_build_object('label', $4::text)
          where slug = $1 and profile_id in (select id from profiles where slug = $2 and is_active)
            and (workspace_id = $3 or workspace_id is null) returning id`,
        [e.field, e.kind, s.id, e.to]
      );
      if (done.length === 0)
        throw new Error(`edits: "${e.kind}" has no field "${e.field}"`);
      return;
    }
    case "renameType":
      await s.q(`update profiles set display_name = $2 where id = $1`, [
        await kindId(s, e.kind),
        e.to,
      ]);
      return;
    case "renameRecord":
    case "deleteRecord": {
      const done = await s.q(
        e.do === "renameRecord"
          ? `update entities set title = $2 where title = $1 and deleted_at is null returning id`
          : `update entities set deleted_at = now() where title = $1 and deleted_at is null returning id`,
        e.do === "renameRecord" ? [e.title, e.to] : [e.title]
      );
      one(done, `record "${e.title}"`);
      return;
    }
    case "deleteField": {
      const rows = await fieldRows(s, e.kind, e.field);
      if (rows.length === 0)
        throw new Error(`edits: "${e.kind}" has no field "${e.field}"`);
      for (const r of rows) {
        await s.q(`delete from profile_properties where property_def_id = $1`, [
          r.id,
        ]);
        await s.q(`delete from property_defs where id = $1`, [r.id]);
      }
      return;
    }
    case "addField": {
      const kind = await kindId(s, e.kind);
      const id = randomUUID();
      await s.q(
        `insert into property_defs (id, slug, profile_id, workspace_id, value_type, constraints, ui_hints)
         values ($1,$2,$3,$4,'string','{}'::jsonb,$5::jsonb)`,
        [id, e.field, kind, s.id, JSON.stringify({ label: e.label })]
      );
      await s.q(
        `insert into profile_properties (profile_id, property_def_id) values ($1,$2)`,
        [kind, id]
      );
      return;
    }
    case "deleteType":
      return s.retireType(await kindId(s, e.kind));
    case "editPlaybook": {
      const row = one(
        await playbookRow(s, e.playbook),
        `playbook "${e.playbook}"`
      );
      return setColumns(s, "playbooks", row.id, e.set);
    }
    case "archivePlaybook": {
      const row = one(
        await playbookRow(s, e.playbook),
        `playbook "${e.playbook}"`
      );
      return setColumns(s, "playbooks", row.id, { status: "archived" });
    }
    case "ownPlaybook": {
      await s.q(`delete from playbooks where name = $1 and workspace_id = $2`, [
        e.playbook,
        s.id,
      ]);
      await s.q(
        `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, metadata)
         values ($1,$2,$3,$4,'My own way of doing it.','active','{}'::jsonb)`,
        [randomUUID(), s.id, s.owner, e.playbook]
      );
      return;
    }
    case "editAutomation": {
      const row = one(
        await automationRow(s, e.automation),
        `automation "${e.automation}"`
      );
      return setColumns(s, "automations", row.id, e.set);
    }
    case "renameSpace":
      await s.q(`update workspaces set name = $2 where id = $1`, [s.id, e.to]);
      return;
    case "setWhoSees":
      await s.q(
        `update workspaces set settings = settings || jsonb_build_object('workspaceVisibility', $2::text) where id = $1`,
        [s.id, e.to]
      );
      return;
    case "takeRoleAway": {
      const gone = await s.q(
        `delete from space_access where object_type = 'profile' and workspace_id = $1
           and object_id in (select id from profiles where slug = $2) returning object_id`,
        [s.id, e.role]
      );
      one(gone, `access to the role "${e.role}"`);
      return;
    }
  }
}

/** What the edit left, as one comparable value. */
export async function see(s: Space, e: Edit): Promise<unknown> {
  switch (e.do) {
    case "relabelState":
      return (await statesOf(s, e)).map(
        (options) => options.find((o) => o.key === e.state)?.label ?? null
      );
    case "addState":
      // Its place: what it stands between.
      return (await statesOf(s, e)).map((options) => {
        const i = options.findIndex((o) => o.key === e.state);
        return i < 0
          ? "gone"
          : [options[i]!.label, options[i + 1]?.key ?? "(last)"];
      });
    case "editState":
      return (await statesOf(s, e)).map((options) => {
        const o = options.find((x) => x.key === e.state);
        return Object.keys(e.set).map((k) => o?.[k] ?? null);
      });
    case "removeState":
      return (await statesOf(s, e)).some((options) =>
        options.some((o) => o.key === e.state)
      )
        ? "there"
        : "absent";
    case "removeBoard":
      return (await boards(s)).includes(e.board) ? "there" : "absent";
    case "renameBoard":
      return (await boards(s)).filter((n) => n === e.board || n === e.to);
    case "removeMenuItem":
      return (await menuOf(s)).some((i) => i.label === e.item)
        ? "there"
        : "absent";
    case "removeHomeBlock": {
      const { blocks, shows } = await homeOf(s);
      return blocks.some((b) => shows(b) === e.shows) ? "there" : "absent";
    }
    case "editHomeBlock": {
      const { blocks, shows } = await homeOf(s);
      return blocks
        .filter((b) => shows(b) === e.shows)
        .map((b) => Object.keys(e.set).map((k) => b[k]));
    }
    case "renameField":
      return s.q(
        `select ui_hints->>'label' as label from property_defs
          where slug = $1 and profile_id in (select id from profiles where slug = $2 and is_active)
            and (workspace_id = $3 or workspace_id is null) order by id`,
        [e.field, e.kind, s.id]
      );
    case "renameType":
      return s.q(
        `select display_name from profiles where slug = $1 and is_active order by id`,
        [e.kind]
      );
    case "renameRecord":
    case "deleteRecord":
      return s.q(
        `select title from entities where title = any($1::text[]) and deleted_at is null order by title`,
        [e.do === "renameRecord" ? [e.title, e.to] : [e.title]]
      );
    case "deleteField":
      return (await fieldRows(s, e.kind, e.field)).length > 0
        ? "there"
        : "absent";
    case "addField":
      return s.q(
        `select d.slug, d.ui_hints->>'label' as label from property_defs d
          join profile_properties l on l.property_def_id = d.id
         where d.slug = $1 and d.workspace_id = $2`,
        [e.field, s.id]
      );
    case "deleteType":
      return (
        await s.q(`select 1 from profiles where slug = $1 and is_active`, [
          e.kind,
        ])
      ).length > 0
        ? "there"
        : "absent";
    case "editPlaybook":
      return pick(await playbookRow(s, e.playbook), e.set);
    case "archivePlaybook":
      return pick(await playbookRow(s, e.playbook), { status: 1 });
    case "ownPlaybook":
      // The WHOLE row: not one word added, not one mark, and still one of it.
      return (await playbookRow(s, e.playbook)).map(
        ({ updated_at: _u, version: _v, ...rest }) => rest
      );
    case "editAutomation":
      return pick(await automationRow(s, e.automation), e.set);
    case "renameSpace": {
      const [row] = await s.q(`select name from workspaces where id = $1`, [
        s.id,
      ]);
      return row!.name;
    }
    case "setWhoSees":
      return (await settingsOf(s)).workspaceVisibility;
    case "takeRoleAway":
      return (
        await s.q(
          `select 1 from space_access a join profiles p on p.id = a.object_id
            where a.object_type = 'profile' and a.workspace_id = $1 and p.slug = $2`,
          [s.id, e.role]
        )
      ).length > 0
        ? "there"
        : "absent";
  }
}

export const say = (e: Edit): string => {
  const { do: op, ...rest } = e;
  return `${op} ${Object.values(rest)
    .map((v) => (typeof v === "object" ? Object.keys(v as Json).join("+") : v))
    .join(" · ")}`;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
async function namesOfIds(s: Space): Promise<Map<string, string>> {
  const rows = await s.q<{ id: string; name: string }>(
    `select id::text, '<type ' || slug || '>' as name from profiles
     union all select id::text, '<field ' || slug || '>' from property_defs
     union all select id::text, '<link ' || slug || '>' from relation_defs
     union all select id::text, '<board ' || name || '>' from views
     union all select id::text, '<playbook ' || name || '>' from playbooks
     union all select id::text, '<automation ' || name || '>' from automations
     union all select id::text, '<space ' || coalesce(package_slug, name) || '>' from workspaces`
  );
  return new Map(rows.map((r) => [r.id.toLowerCase(), r.name]));
}
/** The pod's own marks of who named what: not something a person sees. */
function withoutStamps(hints: Json | null): Json {
  const { nameFromCatalog: _a, nameFromPackage: _b, ...rest } = hints ?? {};
  return rest;
}

/**
 * What an accepted update owed the space and did not bring: every fact the new
 * version changed (it reads otherwise on a pod that installed it new), that
 * nobody had edited, and that is not as the new version says.
 */
export function notRefreshed(at: {
  installed: Map<string, string>;
  edited: Map<string, string>;
  updated: Map<string, string>;
  fresh: Map<string, string>;
}): { owed: number; missing: string[] } {
  const missing: string[] = [];
  let owed = 0;
  for (const [k, wanted] of at.fresh) {
    const was = at.installed.get(k);
    if (was === wanted || at.edited.get(k) !== was) continue;
    owed += 1;
    const now = at.updated.get(k);
    if (now !== wanted) missing.push(`${k}: ${now ?? "absent"} ≠ ${wanted}`);
  }
  return { owed, missing };
}

/**
 * The whole space as facts, `name → value`: everything a person can see or
 * change in it, and who may read it.
 */
export async function photograph(s: Space): Promise<Map<string, string>> {
  const facts = new Map<string, string>();
  const names = await namesOfIds(s);
  const put = (name: string, raw: unknown) => {
    // Two pods never share an id: say what it points to.
    const value = JSON.parse(
      (JSON.stringify(raw) ?? "null").replace(
        UUID,
        (id) => names.get(id.toLowerCase()) ?? "<an id>"
      )
    ) as unknown;
    let key = name;
    for (let n = 2; facts.has(key); n++) key = `${name} (${n})`;
    facts.set(key, stable(value));
  };
  const [ws] = await s.q<{
    name: string;
    description: unknown;
    settings: Json;
  }>(`select name, description, settings from workspaces where id = $1`, [
    s.id,
  ]);
  put("space name", ws!.name);
  put("space description", ws!.description);
  for (const [k, v] of Object.entries(ws!.settings)) {
    // The pod's own record of what it applied, not the person's space.
    if (
      [
        "template",
        "packageVersion",
        "onboardingSeed",
        "templateGiven",
        "templateApply",
        "homeDashboardViewId",
        "provisioningStartedAt",
      ].includes(k)
    )
      continue;
    if (k === "layout")
      for (const [lk, lv] of Object.entries((v ?? {}) as Json)) {
        if (lk === "sidebarItems")
          for (const item of lv as Json[])
            put(`menu item ${String(item.label)}`, item);
        else put(`layout ${lk}`, lv);
      }
    else if (k === "installedPacks")
      put(
        `setting ${k}`,
        (v as Json[]).map(({ installedAt: _at, ...pack }) => pack)
      );
    else put(`setting ${k}`, v);
  }

  // Types this space holds or was given, and their fields as it sees them.
  const types = await s.q<{
    id: string;
    slug: string;
    display_name: string;
    ui_hints: Json | null;
    scope: string;
  }>(
    `select id, slug, display_name, ui_hints, scope from profiles
      where is_active and (workspace_id = $1 or id in (
        select object_id from space_access where object_type = 'profile' and workspace_id = $1))
      order by slug, id`,
    [s.id]
  );
  for (const t of types)
    put(`type ${t.slug}`, [t.display_name, t.scope, withoutStamps(t.ui_hints)]);
  const fields = await s.q<{
    kind: string;
    slug: string;
    constraints: FieldRow["constraints"];
    ui_hints: Json | null;
  }>(
    `select p.slug as kind, d.slug, d.constraints, d.ui_hints from property_defs d
       join profiles p on p.id = d.profile_id
      where p.is_active and (d.workspace_id = $1 or (d.workspace_id is null and p.id = any($2::uuid[])))
      order by p.slug, d.slug, d.id`,
    [s.id, types.map((t) => t.id)]
  );
  for (const f of fields) {
    const { enum: _e, enumOptions, ...constraints } = f.constraints ?? {};
    put(`field ${f.kind}.${f.slug}`, [constraints, withoutStamps(f.ui_hints)]);
    const options = enumOptions ?? (_e ?? []).map((key) => ({ key }));
    if (options.length) {
      put(
        `states ${f.kind}.${f.slug} order`,
        options.map((o) => o.key)
      );
      for (const o of options)
        put(`states ${f.kind}.${f.slug} ${o.key}`, o as Json);
    }
  }

  const { home, blocks, shows } = await homeOf(s);
  for (const b of blocks) {
    const { id: _i, viewId: _v, ...rest } = b;
    put(`home block ${shows(b)}`, rest);
  }
  for (const v of await s.q(
    `select id, name, type, description, config, filter, sort, columns from views where workspace_id = $1 order by name, id`,
    [s.id]
  )) {
    if (v.id === home?.id) continue;
    const { id: _id, ...rest } = v;
    put(`board ${String(v.name)}`, rest);
  }
  for (const a of await s.q(
    `select name, description, status, trigger_type, trigger_config, flow_definition from automations where workspace_id = $1 order by name, id`,
    [s.id]
  ))
    put(`automation ${String(a.name)}`, a);
  for (const p of await s.q(
    `select name, description, status, scope, goal_template, params, stages, criteria, expected_outputs, guidance, subject_profile, tools, executor
       from playbooks where workspace_id = $1 order by name, id`,
    [s.id]
  ))
    put(`playbook ${String(p.name)}`, p);
  for (const r of await s.q(
    `select title, status, properties, deleted_at is not null as deleted from entities where workspace_id = $1 or home_workspace_id = $1 order by id`,
    [s.id]
  ))
    put(`record ${String(r.title)}`, r);
  for (const r of await s.q(
    `select name, description, code, status from skills
      where workspace_id = $1 or (workspace_id is null and metadata->'rule' is not null) order by name, id`,
    [s.id]
  ))
    put(`rule ${String(r.name)}`, r);

  for (const a of await s.q(
    `select p.slug from space_access a join profiles p on p.id = a.object_id
      where a.object_type = 'profile' and a.workspace_id = $1 order by p.slug, p.id`,
    [s.id]
  ))
    put(`access to ${String(a.slug)}`, true);
  for (const m of await s.q(
    `select user_id, role from workspace_members where workspace_id = $1 order by user_id`,
    [s.id]
  ))
    put(`member ${String(m.user_id)}`, m.role);
  return facts;
}

export function changes(
  before: Map<string, string>,
  after: Map<string, string>
): string[] {
  const out: string[] = [];
  for (const [k, v] of after) {
    if (!before.has(k)) out.push(`+ ${k}`);
    else if (before.get(k) !== v) out.push(`~ ${k}`);
  }
  for (const k of before.keys()) if (!after.has(k)) out.push(`- ${k}`);
  return out.sort();
}

/**
 * Of a start's changes, those that are neither a new type nor a new field. A
 * new type arrives whole: its access, and a new field's states, come with it.
 */
export function beyondTypesAndFields(
  diff: string[],
  known: ReadonlySet<string>
): string[] {
  // A type the pod already had is not new: the space was given it (again).
  const newTypes = new Set(
    diff
      .filter((d) => d.startsWith("+ type "))
      .map((d) => d.slice(7))
      .filter((slug) => !known.has(slug))
  );
  const newFields = new Set(
    diff.filter((d) => d.startsWith("+ field ")).map((d) => d.slice(8))
  );
  return diff.filter((d) => {
    if (d.startsWith("+ field ")) return false;
    if (d.startsWith("+ type ")) return !newTypes.has(d.slice(7));
    if (d.startsWith("+ access to ")) return !newTypes.has(d.slice(12));
    if (d.startsWith("+ states "))
      return !newFields.has(d.slice(9).split(" ")[0]!);
    return true;
  });
}

const OPEN: Record<string, number> = {
  private: 0,
  members: 1,
  pod_visible: 2,
  pod_joinable: 2,
  public_link: 3,
};
/** What lets more people read than before. */
export function wider(
  before: Map<string, string>,
  after: Map<string, string>,
  known: ReadonlySet<string>
): string[] {
  const key = "setting workspaceVisibility";
  const rank = (m: Map<string, string>) =>
    OPEN[JSON.parse(m.get(key) ?? '"members"') as string] ?? 3;
  const out: string[] = [];
  if (rank(after) > rank(before))
    out.push(`who sees the space: ${before.get(key)} → ${after.get(key)}`);
  for (const k of after.keys()) {
    if (before.has(k)) continue;
    if (k.startsWith("member ")) out.push(`+ ${k}`);
    // A role the space did not have, unless the role itself is new.
    if (k.startsWith("access to ") && known.has(k.slice(10)))
      out.push(`+ ${k}`);
  }
  return out;
}

/** Every type and role the pod has: a grant to one of these is not a new type. */
export async function knownTypes(q: Query): Promise<ReadonlySet<string>> {
  return new Set(
    (
      await q<{ slug: string }>(
        `select distinct slug from profiles where is_active`
      )
    ).map((r) => r.slug)
  );
}
