/**
 * The edits trial's operations: how each edit is made, and what is looked at
 * to say it is still there. The edits are data (`edits.ts`); this is the only
 * code they need.
 *
 * Each edit goes through the app's own door (`doors.ts`), so the row is left as
 * a person's click leaves it: a field taken off a type is only unhooked, an
 * automation can be paused, archived or deleted, and a change of the menu sends
 * the space's whole settings back. A door that refuses makes the row NOT MADE.
 */
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { App } from "./doors.js";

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
  /** What a state says about itself, taken off: its colour, its category. */
  | {
      do: "clearState";
      kind: string;
      field: string;
      state: string;
      clear: string[];
    }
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
  /** What a type says about itself (`description`), or its look. */
  | { do: "clearType"; kind: string; clear: "description" | "presentation" }
  /** What a new record says in a field, or where its path starts. */
  | { do: "clearStart"; kind: string; field: string }
  /**
   * The type of record a field points to, as far as the app lets go of it: the
   * rule on the field. The stored target and the kind of link have no door.
   */
  | { do: "clearTarget"; kind: string; field: string }
  /** The field may be left empty again. */
  | { do: "clearRequired"; kind: string; field: string }
  /** Their own type, with a name the new version also gives to one. */
  | { do: "ownType"; slug: string; name: string }
  | { do: "editPlaybook"; playbook: string; set: Json }
  | { do: "archivePlaybook"; playbook: string }
  /** The person's own playbook of that name, with no template mark on it. */
  | { do: "ownPlaybook"; playbook: string }
  | { do: "editAutomation"; automation: string; set: Json }
  | { do: "pauseAutomation"; automation: string }
  | { do: "archiveAutomation"; automation: string }
  | { do: "deleteAutomation"; automation: string }
  /** The schedule a playbook carries itself. */
  | { do: "pauseSchedule"; playbook: string }
  | { do: "renameSpace"; to: string }
  | { do: "setWhoSees"; to: "private" | "members" | "pod_visible" }
  | { do: "takeRoleAway"; role: string };

export interface Space {
  q: Query;
  id: string;
  owner: string;
  app: App;
}

/** `october` and `december`: versions an old pod went through before `live`. */
/**
 * `after`: the version after the next, one harmless field more. `changed`: the
 * one after that, where the template changes one automation.
 */
export type Which =
  "october" | "december" | "live" | "next" | "after" | "changed";
/** The versions this trial makes up from the next one. */
export const madeUp = (which: Which): boolean =>
  which === "after" || which === "changed";

export function templateBody(slug: string, which: Which): Json {
  const here = dirname(fileURLToPath(import.meta.url));
  const body = JSON.parse(
    gunzipSync(
      readFileSync(
        join(
          here,
          "fixtures",
          `${slug}.${madeUp(which) ? "next" : which}.json.gz`
        )
      )
    ).toString("utf8")
  ) as Json;
  if (which === "next" && laterHours)
    for (const key of ["automations", "playbooks"])
      body[key] = threeHoursLater(body[key]);
  if (which === "next" && newType && slug === "brand-library")
    body.profiles = [...((body.profiles ?? []) as Json[]), NEW_TYPE];
  if ((which === "next" || madeUp(which)) && slug === "finance")
    bindDueDates(body);
  if (which === "next" && everything) changeEverything(body);
  if (madeUp(which))
    for (const p of (body.profiles ?? []) as Json[])
      if (p.slug === secondFieldOn.get(slug))
        p.properties = [...((p.properties ?? []) as Json[]), SECOND_FIELD];
  if (which === "changed")
    for (const a of (body.automations ?? []) as Json[])
      if (a.name === changedAutomation.get(slug)) {
        a.description = `${String(a.description ?? "")} Said another way.`;
        const { nodes } = a.flowDefinition as {
          nodes: Array<{ data: Json }>;
        };
        const last = nodes.at(-1)!;
        last.data = { ...last.data, label: `${String(last.data.label)}, new` };
      }
  return body;
}
/**
 * Money's cure for a late invoice (finding 31fac9ca) ties two states it already
 * has to the due date. Until the template says so itself, the new version is
 * given it here: does a space that ALREADY has invoices get it by updating?
 */
export let boundHere = false;
function bindDueDates(body: Json): void {
  const invoice = ((body.profiles ?? []) as Json[]).find(
    (p) => p.slug === "invoice"
  );
  const states = ((invoice?.lifecycle as Json | undefined)?.options ??
    []) as Json[];
  for (const o of states)
    if ((o.key === "sent" || o.key === "overdue") && !o.dateBinding) {
      o.dateBinding = "due-date";
      boundHere = true;
    }
}

/**
 * The new version says everything another way: each description, colour, field
 * name and state name. What the pod wrongly holds for untouched is overwritten.
 */
let everything = false;
export const sayEverythingAnew = (on: boolean) => void (everything = on);
function changeEverything(body: Json): void {
  const list = (v: unknown) => (Array.isArray(v) ? (v as Json[]) : []);
  const anew = (o: Json, key: string) => {
    if (typeof o[key] === "string") o[key] = `${o[key]} (anew)`;
  };
  for (const p of list(body.profiles)) {
    anew(p, "description");
    if (p.color) p.color = p.color === "teal" ? "rose" : "teal";
    for (const o of list((p.lifecycle as Json | undefined)?.options))
      anew(o, "label");
    for (const f of list(p.properties)) {
      anew(f, "label");
      for (const o of list((f.constraints as Json | undefined)?.enumOptions))
        anew(o, "label");
    }
  }
  for (const key of ["views", "playbooks", "automations"])
    for (const o of list(body[key])) anew(o, "description");
}
/** What the version after the next adds, and to which type of each template. */
export const SECOND_FIELD = {
  slug: "second-look",
  label: "Second look",
  valueType: "string",
  inputType: "text",
};
export const secondFieldOn = new Map<string, string>();
/** Template → the automation its last version changes. */
export const changedAutomation = new Map<string, string>();
/**
 * No new version of ours brings a whole new type today: this one is invented,
 * so that the day one does, it is known to arrive.
 */
export const NEW_TYPE = {
  slug: "brand-moodboard",
  displayName: "Moodboard",
  scope: "WORKSPACE",
  icon: "image",
  color: "teal",
  description: "A page of pictures that says how the brand should feel.",
  properties: [
    { slug: "mood", label: "Mood", valueType: "string", inputType: "text" },
  ],
};
let newType = false;
export const bringNewType = (on: boolean) => void (newType = on);
/** The new version runs every schedule three hours later. */
let laterHours = false;
export const runLater = (on: boolean) => void (laterHours = on);
function threeHoursLater(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(threeHoursLater);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, threeHoursLater(x)])
    );
  const cron = typeof v === "string" && /^(\d+) (\d+) (\S+ \S+ \S+)$/.exec(v);
  return cron ? `${cron[1]} ${Number(cron[2]) + 3} ${cron[3]}` : v;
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
  hints: Json | null;
  kind: string;
  scope: string;
  /** It is the type's lifecycle. */
  path: boolean;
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
/** The field as the type has it: a definition no longer hooked is not one. */
async function fieldRows(
  s: Space,
  kind: string,
  field: string
): Promise<FieldRow[]> {
  return s.q<FieldRow>(
    `select d.id, d.constraints, d.ui_hints as hints,
            p.id as kind, p.scope, bool_or(l.is_lifecycle) as path
       from property_defs d
       join profile_properties l on l.property_def_id = d.id
       join profiles p on p.id = l.profile_id
      where d.slug = $1 and p.slug = $2 and p.is_active
        and (d.workspace_id = $3 or d.workspace_id is null)
      group by d.id, p.id
      order by d.id`,
    [field, kind, s.id]
  );
}

const requiredOf = (s: Space, e: { kind: string; field: string }) =>
  s.q<{ id: string; kind: string; required: boolean }>(
    `select d.id, p.id as kind, l.required
       from property_defs d
       join profile_properties l on l.property_def_id = d.id
       join profiles p on p.id = l.profile_id
      where d.slug = $1 and p.slug = $2 and p.is_active
        and (d.workspace_id = $3 or d.workspace_id is null)
      order by d.id`,
    [e.field, e.kind, s.id]
  );
const startsOf = (s: Space, kind: string, field: string) =>
  s.q<{ id: string; path: boolean; starts: unknown; constraints: Json | null }>(
    `select d.id, l.is_lifecycle as path, d.constraints,
            case when l.is_lifecycle then l.default_value
                 else d.constraints->'defaultValue' end as starts
       from property_defs d
       join profile_properties l on l.property_def_id = d.id
       join profiles p on p.id = l.profile_id
      where d.slug = $1 and p.slug = $2 and p.is_active
        and (d.workspace_id = $3 or d.workspace_id is null)
      order by d.id`,
    [field, kind, s.id]
  );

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
    if (r.path) {
      const gone = optionsOf(r).filter(
        (o) => !next.some((n) => n.key === o.key)
      );
      await s.app.propertyDefs.changeLifecycleOptions({
        id: r.id,
        options: next,
        remap: Object.fromEntries(gone.map((o) => [o.key, next[0]!.key])),
      });
    } else
      await s.app.propertyDefs.update({
        id: r.id,
        constraints: {
          ...r.constraints,
          enum: next.map((o) => o.key),
          enumOptions: next,
        },
      });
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

/** A door that only files a proposal did not make the edit. */
function done(reply: unknown): void {
  const status = (reply as { status?: unknown } | null)?.status;
  if (status === "proposed" || status === "denied")
    throw new Error(`edits: the door answered "${String(status)}"`);
}
/** The settings as the app holds them, and the whole of them sent back. */
async function saveSettings(
  s: Space,
  change: (settings: Json) => Json
): Promise<void> {
  const space = (await s.app.workspaces.get({ id: s.id })) as unknown as {
    settings: Json;
  };
  done(
    await s.app.workspaces.update({
      id: s.id,
      settings: change(space.settings ?? {}),
    })
  );
}
async function saveHome(
  s: Space,
  shown: string,
  change: (blocks: Block[], isIt: (b: Block) => boolean) => Block[]
): Promise<void> {
  const { home, blocks, shows } = await homeOf(s);
  const isIt = (b: Block) => shows(b) === shown;
  one(blocks.filter(isIt), `Home block showing "${shown}"`);
  await s.app.views.update({
    id: home!.id,
    config: { ...home!.config, blocks: change(blocks, isIt) },
    metadata: { userAuthored: true },
  });
}
async function board(s: Space, name: string): Promise<string> {
  const rows = await s.q<{ id: string }>(
    `select id from views where workspace_id = $1 and name = $2`,
    [s.id, name]
  );
  return one(rows, `board "${name}"`).id;
}
/** A playbook's own schedules: whether each runs, and when. */
export async function schedulesOf(
  s: Space,
  playbook: string
): Promise<Array<{ state: string; cron?: string }>> {
  return (await schedules(s, playbook)).map((w) => ({
    state: w.state,
    cron: w.activator?.cron,
  }));
}
/** When the new version runs a playbook by itself. */
export function newHours(slug: string, playbook: string): string[] {
  type P = { name: string; activators?: Array<{ on: string; cron?: string }> };
  const all = (templateBody(slug, "next").playbooks ?? []) as P[];
  return (all.find((x) => x.name === playbook)?.activators ?? [])
    .filter((a) => a.on === "schedule")
    .map((a) => a.cron!);
}
async function schedules(s: Space, playbook: string) {
  const row = one(await playbookRow(s, playbook), `playbook "${playbook}"`);
  const all = await s.app.workers.list({ playbookId: row.id as string });
  return all.filter((w) => w.activator?.on === "schedule");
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
    case "clearState":
      return changeStates(s, e, (options) => {
        const it = one(
          options.filter((o) => o.key === e.state),
          `state "${e.state}"`
        );
        const said = e.clear.filter((k) => it[k] == null);
        if (said.length > 0)
          throw new Error(`edits: "${e.state}" says no ${said.join(", ")}`);
        return options.map((o) =>
          o.key === e.state
            ? (Object.fromEntries(
                Object.entries(o).filter(([k]) => !e.clear.includes(k))
              ) as Option)
            : o
        );
      });
    case "removeState":
      return changeStates(s, e, (options) => {
        one(
          options.filter((o) => o.key === e.state),
          `state "${e.state}"`
        );
        return options.filter((o) => o.key !== e.state);
      });
    case "removeBoard":
      await s.app.views.delete({ id: await board(s, e.board) });
      return;
    case "renameBoard":
      await s.app.views.update({ id: await board(s, e.board), name: e.to });
      return;
    case "removeMenuItem":
      one(
        (await menuOf(s)).filter((i) => i.label === e.item),
        `menu item "${e.item}"`
      );
      return saveSettings(s, (settings) => {
        const layout = settings.layout as Json & { sidebarItems: Json[] };
        return {
          ...settings,
          layout: {
            ...layout,
            sidebarItems: layout.sidebarItems.filter((i) => i.label !== e.item),
          },
        };
      });
    case "removeHomeBlock":
      return saveHome(s, e.shows, (blocks, isIt) =>
        blocks.filter((b) => !isIt(b))
      );
    case "editHomeBlock":
      return saveHome(s, e.shows, (blocks, isIt) =>
        blocks.map((b) => (isIt(b) ? { ...b, ...e.set } : b))
      );
    case "renameField": {
      const rows = await fieldRows(s, e.kind, e.field);
      if (rows.length === 0)
        throw new Error(`edits: "${e.kind}" has no field "${e.field}"`);
      for (const r of rows)
        await s.app.propertyDefs.update({
          id: r.id,
          uiHints: { ...r.hints, label: e.to },
        });
      return;
    }
    case "renameType":
      await s.app.profiles.update({
        id: await kindId(s, e.kind),
        displayName: e.to,
      });
      return;
    case "renameRecord":
    case "deleteRecord": {
      const rows = await s.q<{ id: string }>(
        `select id from entities where title = $1 and deleted_at is null`,
        [e.title]
      );
      const { id } = one(rows, `record "${e.title}"`);
      done(
        e.do === "renameRecord"
          ? await s.app.entities.update({ id, title: e.to })
          : await s.app.entities.delete({ id })
      );
      return;
    }
    case "deleteField": {
      const rows = await fieldRows(s, e.kind, e.field);
      if (rows.length === 0)
        throw new Error(`edits: "${e.kind}" has no field "${e.field}"`);
      for (const r of rows) {
        if (r.scope !== "system") {
          await s.app.profileProperties.unlink({
            profileId: r.kind,
            propertyDefId: r.id,
          });
          continue;
        }
        // A built-in type: the app proposes it, and the person approves.
        const reply = (await s.app.propertyDefs.proposeRetire({
          id: r.id,
        })) as { proposalId?: string; reasons?: string[] };
        if (!reply.proposalId)
          throw new Error(`edits: refused, ${reply.reasons?.join("; ")}`);
        await s.app.proposals.approve({ proposalId: reply.proposalId });
      }
      return;
    }
    case "addField": {
      const profileId = await kindId(s, e.kind);
      const made = (await s.app.propertyDefs.create({
        slug: e.field,
        valueType: "string",
        uiHints: { label: e.label },
        profileId,
        overlay: true,
      })) as unknown as { propertyDef: { id: string } };
      await s.app.profileProperties.link({
        profileId,
        propertyDefId: made.propertyDef.id,
      });
      return;
    }
    case "clearType": {
      const id = await kindId(s, e.kind);
      const [row] = await s.q<{ hints: Json | null }>(
        `select ui_hints as hints from profiles where id = $1`,
        [id]
      );
      const { [e.clear]: had, ...rest } = row!.hints ?? {};
      if (had == null) throw new Error(`edits: "${e.kind}" says none`);
      await s.app.profiles.update({ id, uiHints: rest });
      return;
    }
    case "clearTarget": {
      const r = one(
        await fieldRows(s, e.kind, e.field),
        `field "${e.field}" of "${e.kind}"`
      );
      const { targetProfileSlug: had, ...rest } = (r.constraints ?? {}) as Json;
      if (had == null) throw new Error(`edits: "${e.field}" points to nothing`);
      await s.app.propertyDefs.update({ id: r.id, constraints: rest });
      return;
    }
    case "clearRequired": {
      const [r] = await requiredOf(s, e);
      if (!r?.required) throw new Error(`edits: "${e.field}" is not required`);
      await s.app.profileProperties.update({
        profileId: r.kind,
        propertyDefId: r.id,
        required: false,
      });
      return;
    }
    case "clearStart": {
      const rows = await startsOf(s, e.kind, e.field);
      const r = one(
        rows.filter((x) => x.starts != null),
        `starting value of "${e.field}"`
      );
      if (r.path)
        await s.app.propertyDefs.update({ id: r.id, initialStatus: null });
      else
        await s.app.propertyDefs.update({
          id: r.id,
          constraints: Object.fromEntries(
            Object.entries(r.constraints ?? {}).filter(
              ([k]) => k !== "defaultValue"
            )
          ),
        });
      return;
    }
    case "ownType":
      await s.app.profiles.create({ slug: e.slug, displayName: e.name });
      return;
    case "deleteType":
      await s.app.profiles.delete({ id: await kindId(s, e.kind) });
      return;
    case "editPlaybook":
    case "archivePlaybook": {
      const row = one(
        await playbookRow(s, e.playbook),
        `playbook "${e.playbook}"`
      );
      const id = row.id as string;
      done(
        e.do === "editPlaybook"
          ? await s.app.playbooks.update({ id, ...e.set })
          : await s.app.playbooks.archive({ id })
      );
      return;
    }
    case "ownPlaybook": {
      // The template's one, if there is one, makes room for theirs.
      for (const row of await playbookRow(s, e.playbook))
        done(
          await s.app.playbooks.update({
            id: row.id as string,
            name: `${e.playbook} (theirs)`,
          })
        );
      done(
        await s.app.playbooks.create({
          name: e.playbook,
          goalTemplate: "My own way of doing it.",
          status: "active",
        })
      );
      return;
    }
    case "editAutomation":
    case "pauseAutomation":
    case "archiveAutomation":
    case "deleteAutomation": {
      const row = one(
        await automationRow(s, e.automation),
        `automation "${e.automation}"`
      );
      const id = row.id as string;
      const { automations } = s.app;
      done(
        e.do === "editAutomation"
          ? await automations.update({ id, ...e.set })
          : e.do === "pauseAutomation"
            ? await automations.pause({ id })
            : e.do === "archiveAutomation"
              ? await automations.archive({ id })
              : await automations.delete({ id })
      );
      return;
    }
    case "pauseSchedule": {
      const running = (await schedules(s, e.playbook)).filter(
        (w) => w.state === "running"
      );
      const { ruleId } = one(running, `running schedule of "${e.playbook}"`);
      done(await s.app.workers.setPaused({ ruleId, paused: true }));
      return;
    }
    case "renameSpace":
      done(await s.app.workspaces.update({ id: s.id, name: e.to }));
      return;
    case "setWhoSees":
      return saveSettings(s, (settings) => ({
        ...settings,
        workspaceVisibility: e.to,
      }));
    case "takeRoleAway":
      await s.app.profiles.revokeAccess({
        profileId: await kindId(s, e.role),
        targetWorkspaceId: s.id,
      });
      return;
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
    case "clearState":
      return (await statesOf(s, e)).map((options) => {
        const o = options.find((x) => x.key === e.state);
        return o ? e.clear.map((k) => o[k] ?? null) : "gone";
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
    case "clearType":
      return s.q(
        `select ui_hints->'${e.clear}' as says from profiles where slug = $1 and is_active order by id`,
        [e.kind]
      );
    case "clearTarget":
      return (await fieldRows(s, e.kind, e.field)).map(
        (r) => (r.constraints as Json | null)?.targetProfileSlug ?? null
      );
    case "clearRequired":
      return (await requiredOf(s, e)).map((r) => r.required);
    case "clearStart":
      return (await startsOf(s, e.kind, e.field)).map((r) => r.starts);
    case "ownType":
      return s.q(
        `select slug, display_name from profiles where slug = $1 and workspace_id = $2 and is_active`,
        [e.slug, s.id]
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
    case "pauseAutomation":
    case "archiveAutomation":
    case "deleteAutomation":
      // Every one of that name: a second, running one is the edit undone.
      return pick(await automationRow(s, e.automation), { status: 1 });
    case "pauseSchedule":
      return (await schedules(s, e.playbook)).map((w) => w.state).sort();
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
  const {
    nameFromCatalog: _a,
    nameFromPackage: _b,
    // What a start has given a built-in type.
    systemFieldsGiven: _c,
    ...rest
  } = hints ?? {};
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

/** What a state of a path says beside its name: the pod acts on these. */
const ACTS = ["category", "humanOnly", "dateBinding", "waits"] as const;

/**
 * Every state of every path the new version declares, as the pod reads it
 * (`getEffectiveLifecycle`, what the boards and the goals' counts use): one
 * line per date binding, and one per part that differs.
 */
export async function statesOfPaths(
  s: Space,
  slug: string,
  when: string,
  pathOf: (kindId: string) => Promise<readonly object[] | undefined>
): Promise<string[]> {
  const out: string[] = [];
  for (const p of (templateBody(slug, "next").profiles ?? []) as Json[]) {
    const options = ((p.lifecycle as Json | undefined)?.options ??
      []) as Json[];
    if (options.length === 0) continue;
    const [kind] = await s.q<{ id: string }>(
      `select id from profiles
        where slug = $1 and is_active
        order by (workspace_id = $2) desc nulls last, (workspace_id is null) desc limit 1`,
      [p.slug, s.id]
    );
    // The person took the type off, or it is another space's: say which.
    if (!kind) {
      out.push(`state ${when} ${slug} ${String(p.slug)}: no such type here`);
      continue;
    }
    const live = (await pathOf(kind.id)) as Json[] | undefined;
    for (const o of options) {
      const has = live?.find((x) => x.key === o.key);
      for (const part of ACTS) {
        const says = stable(o[part] ?? null);
        const now = stable(has?.[part] ?? null);
        if (says === now && (part !== "dateBinding" || o[part] == null))
          continue;
        out.push(
          `state ${when} ${slug} ${String(p.slug)}.${String(o.key)}.${part}: ${
            says === now
              ? `here ${now}`
              : `MISSING, wants ${says}, has ${has ? now : "no such state"}`
          }`
        );
      }
    }
  }
  return out;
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
        "updateNotices",
        "updateParts",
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
