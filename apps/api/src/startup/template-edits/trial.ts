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
 *   4. a person accepts the update (`applyPackageUpdate`), boxes as the page has
 *      them, or all empty;
 *   5. another pod installs the new version new. What nobody had edited must
 *      read on the updated space as it reads there.
 * After 3 and after 4: every edit is still there. After 3, the space gained
 * nothing but new types and new fields. After both, nobody can read more.
 *
 * A row marked `red` must be red (see `edits.ts`): an unexpected green fails.
 *
 * Stubbed: the network, the job queue, realtime and side-effect fan-out.
 * NOT covered: connectors, skills and cells a template needs (left out of the
 * fixtures), a
 * concurrent start.
 *
 * AN OLD POD (`makeOldPod`, then `trial(..., { oldPod })`): the software of 21
 * December 2026 installs the templates of October, takes the edits, restarts on
 * the versions of December and of today, and the pod is saved. The new
 * software opens it, migrations included. What the old software had already put
 * back is told apart from what the new version loses.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  CONVERSION_MANIFEST,
  ProfileResolutionService,
  db,
  ensureSystemProfiles,
  runConversions,
  sql as podSql,
} from "@synap/database";
import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { runStartupHooks } from "../../startup-hooks.js";
import { BOOT_CONVERSION_OPTIONS } from "../boot-status.js";
import { installTemplateFromCatalog } from "../../../../../packages/api/src/routers/workspaces.js";
import { getPackageUpdatePlan } from "../../../../../packages/api/src/services/package-updates/plan.js";
import { applyPackageUpdate } from "../../../../../packages/api/src/services/package-updates/apply.js";
import { packageUpdatesRouter } from "../../../../../packages/api/src/routers/package-updates.js";
import { listInstalledPackages } from "../../../../../packages/api/src/services/package-updates/standing.js";
import type { Context } from "../../../../../packages/api/src/types/context.js";
import { appliedPackageVersion } from "../../../../../packages/api/src/services/applied-package-version.js";
import { appOf } from "./doors.js";
import { redOf, type EditRow, type WholeSpaceRed } from "./edits.js";
import {
  openPod,
  openSavedPod,
  q,
  savePod,
  type SavedPod,
} from "./pod-database.js";
import {
  NEW_TYPE,
  SECOND_FIELD,
  beyondTypesAndFields,
  boundHere,
  bringNewType,
  changes,
  knownTypes,
  make,
  newHours,
  notRefreshed,
  photograph,
  runLater,
  sayEverythingAnew,
  schedulesOf,
  say,
  see,
  stable,
  statesOfPaths,
  changedAutomation,
  madeUp,
  secondFieldOn,
  templateBody,
  wider,
  type Space,
  type Which,
} from "./harness.js";

let OWNER: string = randomUUID();
/** Set by the test file: the rows this pod carries. */
let rows: EditRow[] = [];
let templates: string[] = [];
/** The rows' templates with what each one requires, first. */
let needed: string[] = [];
function withRequired(): string[] {
  const out: string[] = [];
  const add = (slug: string) => {
    if (out.includes(slug)) return;
    const deps = (templateBody(slug, "live").dependencies ?? []) as Array<{
      slug: string;
    }>;
    deps.forEach((d) => add(d.slug));
    out.push(slug);
  };
  templates.forEach(add);
  return out;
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

async function catalogServes(which: Which): Promise<void> {
  for (const slug of needed.filter((x) => hasBody(x, which))) {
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
        // As the catalog names it: the hash of what it serves.
        appliedPackageVersion(body),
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
/** Each space after its update. */
const lastPhoto = new Map<string, Map<string, string>>();
const whole = new Map<
  string,
  { beyond: string[]; widerAtStart: string[]; widerAtUpdate: string[] }
>();
/** Fields the new version adds to a type the old one had: `type.field`. */
function newFieldsOf(slug: string): string[] {
  type Body = {
    profiles?: Array<{ slug: string; properties?: Array<{ slug: string }> }>;
  };
  const live = new Map(
    ((templateBody(slug, "live") as Body).profiles ?? []).map((p) => [
      p.slug,
      new Set((p.properties ?? []).map((f) => f.slug)),
    ])
  );
  return ((templateBody(slug, "next") as Body).profiles ?? []).flatMap((p) =>
    (p.properties ?? [])
      .filter((f) => live.has(p.slug) && !live.get(p.slug)!.has(f.slug))
      .map((f) => `${p.slug}.${f.slug}`)
  );
}
/** What a line of the page calls a type or a field that only `next` has. */
function newNamesOf(slug: string): string[] {
  type P = {
    slug: string;
    displayName?: string;
    properties?: Array<{ slug: string; label?: string }>;
  };
  const types = (which: Which) =>
    (templateBody(slug, which).profiles ?? []) as P[];
  const live = new Map(types("live").map((p) => [p.slug, p]));
  return types("next").flatMap((p) => {
    const old = live.get(p.slug);
    if (!old) return [`"${p.displayName ?? p.slug}"`];
    const had = new Set((old.properties ?? []).map((f) => f.slug));
    return (p.properties ?? [])
      .filter((f) => !had.has(f.slug))
      .flatMap((f) =>
        [p.displayName, old.displayName].map(
          (name) => `Field "${f.label ?? f.slug}" (${name})`
        )
      );
  });
}
/** New fields the start did not bring: it did not do its work on the space. */
const notBrought = new Map<string, string[]>();
/** Templates whose first install said it did not finish, and why. */
const unfinished = new Map<string, string>();
/**
 * The interrupted trial: the first yes stops half way (no playbook can be
 * written), then a second yes. Whether each happened, per template.
 */
let stopFirstYes = false;
/**
 * The pod was made before the pod kept what a template gave: a pod of today,
 * at its first start on the new version.
 */
let madeBefore = false;
/** The new software starts once on the version the pod has. */
let ownStart = false;
const stopped = new Map<string, boolean>();
const finishedAfterStop = new Map<string, boolean>();
/** The new version's own playbooks that the space does not have. */
async function newPlaybooksMissing(slug: string): Promise<string[]> {
  const names = (which: "live" | "next") =>
    (
      (templateBody(slug, which).playbooks ?? []) as Array<{ name: string }>
    ).map((p) => p.name);
  const old = new Set(names("live"));
  const have = new Set(
    (
      await q<{ name: string }>(
        `select name from playbooks where workspace_id = $1`,
        [spaces.get(slug)!.id]
      )
    ).map((p) => p.name)
  );
  return names("next").filter((n) => !old.has(n) && !have.has(n));
}
async function playbooksRefuse(on: boolean): Promise<void> {
  await q(`drop trigger if exists trial_stop on playbooks`);
  if (!on) return;
  await q(`create or replace function trial_stop() returns trigger language plpgsql
           as $$ begin raise exception 'the pod stopped here'; end $$`);
  await q(`create trigger trial_stop before insert or update on playbooks
           for each row execute function trial_stop()`);
}
/** The same, for the new version on a new pod. */
const newUnfinished = new Map<string, string>();
const refreshed = new Map<string, { owed: number; missing: string[] }>();
/** Names written although their box was left empty. */
const writtenAnyway: string[] = [];
/** What the new version lists and a new pod does not have (level 2). */
const promised = new Map<string, string[]>();
function promisedButAbsent(
  slug: string,
  on: Map<string, string>,
  types: ReadonlySet<string>
): string[] {
  type Named = { name?: string; slug?: string; displayName?: string };
  const body = templateBody(slug, "next") as Record<string, Named[]> & {
    profiles?: Array<{ slug: string; properties?: Named[] }>;
  };
  return [
    ...(body.views ?? []).map((v) => `board ${v.name ?? v.displayName}`),
    ...(body.playbooks ?? []).map((p) => `playbook ${p.name}`),
    ...(body.automations ?? []).map((a) => `automation ${a.name}`),
    ...(body.profiles ?? []).map((p) => `type ${p.slug}`),
    // A system type is every space's: the space holds no grant of its own.
  ].filter((k) => !on.has(k) && !types.has(k.replace(/^type /, "")));
}
/** Templates whose accepted update did not finish, and why. */
const broken = new Map<string, string>();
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

/** A new pod after its install and first start: before any template. */
async function birth(): Promise<void> {
  await openPod();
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

  await ensureSystemProfiles();
  await start();
}

async function photos(): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  for (const slug of templates)
    out.set(slug, await photograph(spaces.get(slug)!));
  return out;
}

/** Install every template the rows need, as a person told to retry does. */
async function installAll(
  which: Which,
  said: Map<string, string>,
  slugs: string[] = needed
): Promise<void> {
  await catalogServes(which);
  for (const slug of slugs) {
    let reply = await installTemplateFromCatalog({ userId: OWNER }, { slug });
    if (reply.warning) {
      said.set(slug, reply.warning);
      reply = await installTemplateFromCatalog({ userId: OWNER }, { slug });
      if (reply.warning)
        notes.push(`install ${which} ${slug}, again: ${reply.warning}`);
    }
    holdSpace(slug, reply.workspaceId);
  }
}
function holdSpace(slug: string, id: string): void {
  spaces.set(slug, { q, id, owner: OWNER, app: appOf(OWNER, id) });
}

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const hasBody = (slug: string, which: Which) =>
  existsSync(
    join(FIXTURES, `${slug}.${madeUp(which) ? "next" : which}.json.gz`)
  );
const rowKey = (row: EditRow) => `${row.template} ${stable(row.edit)}`;

interface OldPod {
  owner: string;
  spaces: Record<string, string>;
  /** Row → what it read right after the person made it. */
  made: Record<string, string>;
  /** Row → why it could not be made. */
  refused: Record<string, string>;
  notes: string[];
  data: SavedPod;
}

function printPod(name: string, saved: OldPod): void {
  const text = gzipSync(JSON.stringify(saved), { level: 9 }).toString("base64");
  const lines = text.match(/.{1,4000}/g)!;
  console.log(
    [
      `OLD-POD ${name} ${lines.length}`,
      ...lines.map((l, i) => `OLD-POD-LINE ${name} ${i} ${l}`),
      ...notes.map((n) => `OLD-POD-NOTE ${name} ${n}`),
      `END-OLD-POD ${name}`,
    ].join("\n")
  );
}

/**
 * The old software's part, run on ITS checkout. The pod is printed, gzipped, in
 * base64 lines: `fixtures/pods/<name>.json.gz` is what comes out.
 */
export function makeOldPod(
  theRows: EditRow[],
  name: string,
  opts: {
    /**
     * The person also accepts each update, as the founder's pod did: every
     * space ends on today's version, recorded as finished. Without it, a space
     * whose template carries automations stays on the version it was installed
     * at: the old software's start brings the types and fields of a newer
     * version, and waits for a yes before it records it.
     */
    accepts?: boolean;
  } = {}
): void {
  rows = theRows;
  templates = [...new Set(rows.map((r) => r.template))];
  needed = withRequired();
  it("lives through October, December and today", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("no network in this test");
    });
    await birth();
    const made: Record<string, string> = {};
    const why: Record<string, string> = {};
    const lost = async (when: string) => {
      for (const row of rows) {
        const was = made[rowKey(row)];
        if (was === undefined) continue;
        const now = stable(await see(spaces.get(row.template)!, row.edit));
        if (now !== was) notes.push(`${when}: put back ${say(row.edit)}`);
      }
    };
    for (const which of ["october", "december", "live"] as const) {
      const fresh = needed.filter((s) => !spaces.has(s) && hasBody(s, which));
      await installAll(which, new Map(), fresh);
      await start();
      await start();
      await lost(which);
      if (opts.accepts) {
        await acceptAsBefore(which);
        await start();
        await lost(`${which}, accepted`);
      }
      for (const row of rows) {
        const key = rowKey(row);
        const space = spaces.get(row.template);
        if (!space || key in made) continue;
        try {
          await make(space, row.edit);
          made[key] = stable(await see(space, row.edit));
          notes.push(`${which}: made ${row.template} ${say(row.edit)}`);
          delete why[key];
        } catch (err) {
          why[key] = (err as Error).message;
        }
      }
      await start();
      await start();
      await lost(`${which}, after two more starts`);
    }
    const behind: string[] = [];
    for (const slug of needed) {
      const pkg = await standingOf(slug);
      notes.push(
        `ends: ${slug} at ${pkg?.installedVersion ?? "no version"}, ${pkg?.hasUpdate ? "behind" : "up to date"}${pkg?.reason ? `, ${pkg.reason}` : ""}`
      );
      if (
        opts.accepts &&
        pkg?.installedVersion !==
          appliedPackageVersion(templateBody(slug, "live"))
      )
        behind.push(slug);
    }
    const saved: OldPod = {
      owner: OWNER,
      spaces: Object.fromEntries([...spaces].map(([s, x]) => [s, x.id])),
      made,
      refused: why,
      notes,
      data: await savePod(),
    };
    printPod(name, saved);
    expect(Object.keys(made).length).toBeGreaterThan(0);
    expect(behind, "not on today's version").toEqual([]);
  }, 900_000);
}

const standingOf = async (slug: string) =>
  (await listInstalledPackages()).find(
    (p) => p.kind === "workspace" && p.slug === slug
  );
/** A yes to every update on offer, on the old software. */
async function acceptAsBefore(which: Which): Promise<void> {
  const ctx = { db, authenticated: true, userId: OWNER } as unknown as Context;
  for (const slug of needed.filter((s) => hasBody(s, which))) {
    const pkg = await standingOf(slug);
    if (!pkg?.hasUpdate) continue;
    const plan = await getPackageUpdatePlan(slug);
    const reply = (await applyPackageUpdate(ctx, {
      slug,
      expectedVersion: pkg.latestVersion!,
      acceptDataChanges: (plan.dataChanges?.items ?? [])
        .filter((c) => !c.destructive)
        .map((c) => c.id),
    })) as { warning?: string };
    notes.push(
      `${which}: accepted ${slug}${reply.warning ? `, ${reply.warning}` : ""}`
    );
  }
}

/**
 * The same pod on the next version it really ran: the saved pod is opened on
 * THIS checkout, started twice, its waiting updates accepted, started again,
 * and saved under its name. Nobody edits: what a start undoes stays undone.
 */
export function startedOnTheNext(
  theRows: EditRow[],
  name: string,
  /** The person makes again, just before, what older versions had undone. */
  opts: { editedJustBefore?: boolean } = {}
): void {
  redo = opts.editedJustBefore ?? false;
  rows = theRows;
  templates = [...new Set(rows.map((r) => r.template))];
  needed = withRequired();
  it("lives on", async () => {
    onlyTheCatalogAnswers();
    oldPod = name;
    const wanted = await openOldPod();
    const from = JSON.parse(
      gunzipSync(
        readFileSync(join(FIXTURES, "pods", `${name}.json.gz`))
      ).toString("utf8")
    ) as OldPod;
    const standing = new Map(wanted);
    let photo = await photos();
    const look = async (when: string) => {
      for (const [row, was] of standing) {
        const now = stable(await see(spaces.get(row.template)!, row.edit));
        if (now === was) continue;
        notes.push(`STEP ${when}: put back ${say(row.edit)}`);
        standing.delete(row);
      }
      const next = await photos();
      for (const slug of templates)
        notes.push(
          ...changes(photo.get(slug)!, next.get(slug)!).map(
            (c) => `STEP ${when}: changed ${slug} ${c.slice(0, 300)}`
          )
        );
      photo = next;
    };
    notes.push(`STEP edits standing before: ${standing.size}`);
    await look("migrations");
    await catalogServes("live");
    await start();
    await look("first start");
    await start();
    await look("second start");
    await acceptAsBefore("live");
    await start();
    await look("updates accepted");
    notes.push(`STEP edits standing after: ${standing.size}`);
    for (const slug of needed) {
      const pkg = await standingOf(slug);
      notes.push(
        `STEP ends: ${slug} at ${pkg?.installedVersion ?? "no version"}, ${pkg?.hasUpdate ? "behind" : "up to date"}${pkg?.reason ? `, ${pkg.reason}` : ""}`
      );
    }
    printPod(name, {
      ...from,
      made: {
        ...from.made,
        ...Object.fromEntries(
          [...wanted].map(([row, was]) => [rowKey(row), was])
        ),
      },
      notes,
      data: await savePod(),
    });
  }, 900_000);
}

let oldPod: string | undefined;
/** The person makes again, last, each edit the old software put back. */
let redo = false;
/**
 * Between two merges a pod updates itself: the saved pod `from` starts once on
 * the software of THIS checkout (main), and is saved again as `name`. Of what
 * the old software had put back, the person makes one half again before that
 * start and the other half after it.
 */
export function passThroughMain(
  theRows: EditRow[],
  from: string,
  name: string
): void {
  rows = theRows;
  templates = [...new Set(rows.map((r) => r.template))];
  needed = withRequired();
  it("starts once on main, edited before and after", async () => {
    onlyTheCatalogAnswers();
    oldPod = from;
    const wanted = await openOldPod();
    const why: Record<string, string> = {};
    const makeAgain = async (some: EditRow[], when: string) => {
      for (const row of some)
        try {
          const space = spaces.get(row.template)!;
          await make(space, row.edit);
          wanted.set(row, stable(await see(space, row.edit)));
          notes.push(`${when}: made ${row.template} ${say(row.edit)}`);
        } catch (err) {
          why[rowKey(row)] = (err as Error).message;
        }
    };
    const again = rows.filter((row) => !wanted.has(row));
    await makeAgain(
      again.filter((_, i) => i % 2 === 0),
      "before main"
    );
    await catalogServes("live");
    await start();
    for (const [row, was] of wanted) {
      const now = stable(await see(spaces.get(row.template)!, row.edit));
      if (now !== was) notes.push(`main: put back ${say(row.edit)}`);
    }
    await makeAgain(
      again.filter((_, i) => i % 2 === 1),
      "after main"
    );
    for (const w of await q<{ slug: string; keys: string }>(
      `select settings->'template'->>'slug' as slug,
              (select string_agg(k, ',') from jsonb_object_keys(coalesce(settings->'templateGiven', '{}'::jsonb)) k) as keys
         from workspaces where settings->'template' is not null`
    ))
      notes.push(`main wrote a record on ${w.slug}: ${w.keys ?? "none"}`);
    printPod(name, {
      owner: OWNER,
      spaces: Object.fromEntries([...spaces].map(([s, x]) => [s, x.id])),
      made: Object.fromEntries(
        [...wanted].map(([row, was]) => [rowKey(row), was])
      ),
      refused: why,
      notes,
      data: await savePod(),
    });
    expect(wanted.size).toBeGreaterThan(0);
  }, 900_000);
}

/** Rows the old software had put back before the new one came. */
const putBack = new Map<EditRow, string>();
async function openOldPod(): Promise<Map<EditRow, string>> {
  const saved = JSON.parse(
    gunzipSync(
      readFileSync(join(FIXTURES, "pods", `${oldPod}.json.gz`))
    ).toString("utf8")
  ) as OldPod;
  OWNER = saved.owner;
  await openSavedPod(saved.data);
  for (const [slug, id] of Object.entries(saved.spaces)) holdSpace(slug, id);
  notes.push(...saved.notes.map((n) => `old software, ${n}`));
  const wanted = new Map<EditRow, string>();
  for (const row of rows) {
    const was = saved.made[rowKey(row)];
    if (was === undefined) {
      refused.set(row, saved.refused[rowKey(row)] ?? "not in the saved pod");
      continue;
    }
    const now = stable(await see(spaces.get(row.template)!, row.edit));
    if (now === was) wanted.set(row, was);
    else putBack.set(row, `${was} → ${now}`);
  }
  // Again, after the old software's last start: nothing puts these back.
  // A row younger than the saved pod is made here, the first time.
  const young = rows.filter(
    (row) =>
      saved.made[rowKey(row)] === undefined &&
      saved.refused[rowKey(row)] === undefined
  );
  for (const row of redo ? [...putBack.keys(), ...young] : []) {
    const space = spaces.get(row.template)!;
    try {
      await make(space, row.edit);
      wanted.set(row, stable(await see(space, row.edit)));
      putBack.delete(row);
      refused.delete(row);
      notes.push(`made again: ${row.template} ${say(row.edit)}`);
    } catch (err) {
      notes.push(
        `not made again: ${row.template} ${say(row.edit)}: ${(err as Error).message}`
      );
    }
  }
  return wanted;
}

/**
 * How the person answers the boxes. `page`: as pod admin sends them when they
 * just press the button, the suggested ones ticked. `none`: every box empty.
 * `schedules`: as `page`, and the new hour of each paused schedule too.
 */
let boxes: "page" | "none" | "schedules" = "page";
/** Lines the person ticks too, beside the suggested ones. */
let tick: RegExp | undefined;
/** The pod never kept the names a template gave (spaces, types, boards). */
let noNames = false;
/** The lines that name each paused playbook, and what became of its schedule. */
const pausedAsked = new Map<
  EditRow,
  Array<{ label: string; suggested?: boolean }>
>();
/** Every line of the page, template → its labels. */
const asked = new Map<string, string[]>();
const pausedNow = new Map<EditRow, Array<{ state: string; cron?: string }>>();
const pausedIn = (slug: string) =>
  rows.flatMap((row) =>
    row.template === slug && row.edit.do === "pauseSchedule"
      ? [{ row, playbook: row.edit.playbook }]
      : []
  );
/** Boxes left empty, `template → what would have changed name`. */
const leftEmpty = new Map<
  string,
  Array<{ from: string; to: string; type: boolean }>
>();
/** What the page says under the line. */
const notedOn = (c: object): string => {
  const { note } = c as { note?: string };
  return note ? ` (says: ${note})` : "";
};
/** A second new version, after a yes with every box left empty. */
let twice = false;
type Line = {
  id: string;
  label: string;
  said: string;
  /** Under "You said no before": there, and not asked. */
  folded: boolean;
};
const linesNow = new Map<string, Line[]>();
const second = new Map<
  string,
  {
    offered: boolean;
    /** Lines of the first page: with none, nothing could be asked again. */
    before: number;
    again: string[];
    folded: number;
    others: string[];
    field?: string;
    byItself: boolean;
    lost: string[];
    unfinished?: string;
    /** The version where the template changed `line`: what is asked then. */
    changed?: { line: string; open: string[]; folded: number };
  }
>();
async function secondVersion(
  wanted: Map<EditRow, string>,
  on: Map<string, Map<string, string>>
): Promise<void> {
  const first = new Map(linesNow);
  // One harmless field, on a type the space still has.
  for (const slug of needed.filter((s) => hasBody(s, "next"))) {
    const kind = (
      (templateBody(slug, "next").profiles ?? []) as Array<{
        slug: string;
        properties?: unknown[];
      }>
    ).find((p) => p.properties?.length && on.get(slug)?.has(`type ${p.slug}`));
    if (kind) secondFieldOn.set(slug, kind.slug);
  }
  await start();
  await catalogServes("after");
  await start();
  const started = await photos();
  for (const slug of needed.filter((s) => secondFieldOn.has(s))) {
    const field = `${secondFieldOn.get(slug)}.${SECOND_FIELD.slug}`;
    const pkg = await standingOf(slug);
    const now = {
      offered: pkg?.hasUpdate === true,
      before: first.get(slug)?.length ?? 0,
      again: [] as string[],
      folded: 0,
      others: [] as string[],
      field,
      byItself: !!started.get(slug)?.has(`field ${field}`),
      lost: [] as string[],
      unfinished: undefined as string | undefined,
      changed: undefined as
        { line: string; open: string[]; folded: number } | undefined,
    };
    second.set(slug, now);
    if (!now.offered) continue;
    try {
      const said = await answers(slug);
      const before = first.get(slug) ?? [];
      for (const l of linesNow.get(slug) ?? [])
        if (l.folded) now.folded++;
        else
          (before.some((b) => b.id === l.id || b.label === l.label)
            ? now.again
            : now.others
          ).push(l.said);
      const reply = (await applyPackageUpdate(
        { db, authenticated: true, userId: OWNER } as unknown as Context,
        { slug, expectedVersion: pkg!.latestVersion!, ...said }
      )) as { warning?: string };
      now.unfinished = reply.warning;
    } catch (err) {
      now.unfinished = (err as Error).message;
    }
  }
  await start();
  // The template now changes one automation the person had said no to.
  for (const slug of second.keys()) {
    const theirs = (
      (templateBody(slug, "next").automations ?? []) as Array<{ name: string }>
    )
      .map((a) => a.name)
      .find((name) =>
        first.get(slug)?.some((l) => l.label === `Automation "${name}"`)
      );
    if (theirs) changedAutomation.set(slug, theirs);
  }
  await catalogServes("changed");
  await start();
  for (const [slug, name] of changedAutomation) {
    if ((await standingOf(slug))?.hasUpdate) await answers(slug);
    else linesNow.set(slug, []);
    const lines = linesNow.get(slug)!;
    second.get(slug)!.changed = {
      line: `Automation "${name}"`,
      open: lines.filter((l) => !l.folded).map((l) => l.label),
      folded: lines.filter((l) => l.folded).length,
    };
  }
  for (const [row, was] of wanted) {
    const space = spaces.get(row.template)!;
    const is = stable(await see(space, row.edit));
    if (is !== was) second.get(row.template)?.lost.push(say(row.edit));
  }
}

async function answers(slug: string): Promise<{
  acceptItems: string[];
  /** The boxes the page drew: only one of them can become a no. */
  shownItems: string[];
  acceptDataChanges: string[];
}> {
  const plan = await getPackageUpdatePlan(slug);
  // The changes to existing records: the page cannot go on without a yes.
  const acceptDataChanges = (plan.dataChanges?.items ?? [])
    .filter((c) => !c.destructive)
    .map((c) => c.id);
  notes.push(...acceptDataChanges.map((id) => `records ${slug}: yes to ${id}`));
  const offered = (plan.spaces ?? []).flatMap((x) => x.choices ?? []);
  notes.push(
    ...offered.map(
      (c) =>
        `${second.size > 0 ? "second box" : "box"} ${slug}: ${c.suggested ? "[x]" : "[ ]"} ${c.label}${notedOn(c)}`
    )
  );
  asked.set(
    slug,
    offered.map((c) => c.label)
  );
  linesNow.set(
    slug,
    offered.map((c) => ({
      id: c.id,
      label: c.label,
      said: `${c.suggested ? "[x]" : "[ ]"} ${c.label}${notedOn(c)}`,
      folded: (c as { saidNo?: boolean }).saidNo === true,
    }))
  );
  const shownItems = offered.map((c) => c.id);
  const hours = new Set<string>();
  for (const { row, playbook } of pausedIn(slug)) {
    const about = offered.filter((c) => c.label.includes(`"${playbook}"`));
    pausedAsked.set(row, about);
    about.forEach((c) => hours.add(c.id));
  }
  if (boxes !== "none")
    return {
      acceptItems: offered
        .filter(
          (c) =>
            c.suggested ||
            (boxes === "schedules" && hours.has(c.id)) ||
            tick?.test(`${c.label}${notedOn(c)}`)
        )
        .map((c) => c.id),
      shownItems,
      acceptDataChanges,
    };
  const names = offered.flatMap((c) => {
    const m = /"([^"]+)" becomes "([^"]+)"/.exec(c.label);
    return m
      ? [{ from: m[1]!, to: m[2]!, type: c.label.startsWith("Kind ") }]
      : [];
  });
  if (names.length > 0) leftEmpty.set(slug, names);
  return { acceptItems: [], shownItems, acceptDataChanges };
}

/**
 * Who gets which question. This person runs the pod AND owns every space: the
 * whole page is theirs, nothing is left "for a pod admin", nothing comes twice.
 */
const wrongAsk: string[] = [];
/** The states of the new version's paths, after an update and on a new pod. */
const pathStates: string[] = [];
async function readWho(when: string): Promise<void> {
  for (const slug of templates) {
    const [row] = await q<{ who: string | null }>(
      `select settings->>'workspaceVisibility' as who from workspaces where id = $1`,
      [spaces.get(slug)!.id]
    );
    whoReads.set(`${slug} ${when}`, row?.who ?? null);
    notes.push(`visibility ${slug} ${when}: ${row?.who ?? "none stored"}`);
  }
}
/** `template moment` → who may read the space. */
const whoReads = new Map<string, string | null>();
async function readStates(when: string): Promise<void> {
  const reader = new ProfileResolutionService(db);
  for (const slug of templates)
    pathStates.push(
      ...(await statesOfPaths(
        spaces.get(slug)!,
        slug,
        when,
        async (id) => (await reader.getEffectiveLifecycle(id))?.options
      ))
    );
}
let updatesCompared = 0;
let asksOwners = true;
async function whoIsAsked(): Promise<void> {
  const notices = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../packages/api/src/services/package-updates/space-update-notices.ts"
  );
  // A version from before the owner's page: there is one page and no notice.
  asksOwners = "getForSpace" in packageUpdatesRouter._def.procedures;
  if (!asksOwners || !existsSync(notices)) return;
  const { syncSpaceUpdateNotices } = (await import(
    /* @vite-ignore */ notices
  )) as { syncSpaceUpdateNotices: () => Promise<unknown> };
  const page = packageUpdatesRouter.createCaller({
    db,
    authenticated: true,
    userId: OWNER,
  } as never);
  const twice = (list: string[]) =>
    list.filter((x, i) => list.indexOf(x) !== i);
  const list = await page.list();
  wrongAsk.push(
    ...list.parts.map((p) => `left for a pod admin: ${p.lines.join("; ")}`),
    ...twice(list.updates.map((u) => u.slug)).map((s) => `listed twice: ${s}`),
    ...list.unreadable
      // Synap's own defaults: this trial's catalog holds templates only.
      .filter((u) => u.slug !== "synap-core")
      .map((u) => `not read: ${u.slug}, ${u.reason}`)
  );
  for (const slug of needed) {
    if ((await standingOf(slug))?.hasUpdate !== true) continue;
    updatesCompared++;
    const listed = list.updates.find((u) => u.slug === slug);
    if (!listed) wrongAsk.push(`${slug}: waits and is not listed`);
    else if (listed.waitsFor)
      wrongAsk.push(`${slug}: said to wait for ${listed.waitsFor}`);
    const whole = await page.get({ slug });
    const own = await page.getForSpace({
      slug,
      workspaceId: spaces.get(slug)!.id,
    });
    const linesOf = (plan: typeof whole) =>
      (plan.spaces ?? []).flatMap((x) => x.choices ?? []);
    const all = linesOf(whole);
    if ((whole.spaces ?? []).some((x) => !x.choices))
      wrongAsk.push(`${slug}: its boxes could not be read`);
    wrongAsk.push(
      ...twice(all.map((c) => c.id)).map((id) => `${slug}: twice, ${id}`),
      ...twice(all.map((c) => c.label)).map((l) => `${slug}: twice, ${l}`),
      ...linesOf(own)
        .filter((c) => !all.some((a) => a.id === c.id))
        .map((c) => `${slug}: only on the owner's page, ${c.label}`)
    );
    // Another pass words these: the page must name the same type.
    const said = JSON.stringify([whole.spaces, whole.dataChanges]);
    const typeIn = (line: string) =>
      /\(([^()]+)\)[^()]*$/.exec(line)?.[1] ?? /"([^"]+)"/.exec(line)?.[1];
    wrongAsk.push(
      ...(own.forAdmin ?? [])
        .filter((l) => !said.includes(typeIn(l) ?? l))
        .map((l) => `${slug}: a pod admin's, and not on the page, ${l}`)
    );
    notes.push(
      `who ${slug}: ${all.length} lines, ${linesOf(own).length} of them the owner's alone, ${(own.forAdmin ?? []).length} for a pod admin`,
      ...(own.forAdmin ?? []).map((l) => `who ${slug}, a pod admin's: ${l}`),
      ...(whole.spaces ?? [])
        .flatMap((x) => x.changes)
        .map((c) => `who ${slug}, the page: ${c.label}: ${stable(c.after)}`)
    );
  }
  // Told once, however often the pod looks.
  await syncSpaceUpdateNotices();
  await syncSpaceUpdateNotices();
  const told = await q<{ title: string }>(
    `select title from notifications where type = 'space.update_waiting' and user_id = $1 and status <> 'actioned'`,
    [OWNER]
  );
  notes.push(
    `who is told: ${told.map((t) => t.title).join(" | ") || "nobody"}`
  );
  if (told.length !== 1) wrongAsk.push(`told ${told.length} times`);
}

/** Exact versions the pod asked the catalog for. */
const versionsAsked = new Set<string>();
function versionOf(slug: string, version: string): object | undefined {
  // The real catalog keeps today's version and nothing older.
  return (["live", "next", "after", "changed"] as const)
    .filter((which) => hasBody(slug, which))
    .map((which) => templateBody(slug, which))
    .find((body) => appliedPackageVersion(body) === version);
}

/** Nothing outside answers, but the catalog about one exact version. */
function onlyTheCatalogAnswers(): void {
  vi.stubGlobal("fetch", async (url: unknown) => {
    const asked = /\/api\/packages\/([^/]+)\/(h-[0-9a-f]{12})$/.exec(
      String(url)
    );
    const body = asked && versionOf(asked[1]!, asked[2]!);
    if (asked)
      versionsAsked.add(
        `${asked[1]} ${asked[2]}: ${body ? "answered" : "not there"}`
      );
    if (asked && !body) return new Response("{}", { status: 404 });
    if (!body) throw new Error("no network in this test");
    return new Response(JSON.stringify({ package: { definition: body } }));
  });
}

async function play(): Promise<void> {
  onlyTheCatalogAnswers();
  let installed = new Map<string, Map<string, string>>();
  let wanted = new Map<EditRow, string>();
  if (oldPod) wanted = await openOldPod();
  else {
    await birth();
    // 1. Install what is published today.
    await installAll("live", unfinished);
    installed = await photos();
  }

  // 2. The person's edits, all on the same used pod.
  for (const row of oldPod ? [] : rows) {
    const space = spaces.get(row.template)!;
    try {
      await make(space, row.edit);
      wanted.set(row, stable(await see(space, row.edit)));
    } catch (err) {
      refused.set(row, (err as Error).message);
    }
  }
  const known = await knownTypes(q);
  const edited = await photos();
  await readWho("edited");
  if (noNames) {
    notes.push("a pod that kept no name a template gave");
    await q(
      `update workspaces set settings = settings #- '{template,nameFromTemplate}'`
    );
    await q(`update profiles set ui_hints = ui_hints - 'nameFromCatalog'`);
    await q(`update views set metadata = metadata - 'nameFromTemplate'`);
  }
  if (madeBefore) {
    notes.push("a pod made before the record");
    await q(`update workspaces set settings = settings - 'templateGiven'`);
    await q(
      `update entities set system_data = system_data - 'seedKey' where system_data ? 'seedKey'`
    );
  }

  // An old pod first starts on the new software, then the catalog moves.
  if (ownStart) {
    await catalogServes("live");
    await start();
    notes.push("the new software started once before the new version came");
  }

  // 3. The catalog moved; the pod starts.
  await catalogServes("next");
  await start();
  await lookAt("start", wanted);
  const started = await photos();
  for (const slug of templates)
    notBrought.set(
      slug,
      newFieldsOf(slug).filter((f) => !started.get(slug)!.has(`field ${f}`))
    );

  await whoIsAsked();

  // 4. A person accepts.
  const ctx = {
    db,
    authenticated: true,
    userId: OWNER,
  } as unknown as Context;
  const standing = async (slug: string) =>
    (await listInstalledPackages()).find(
      (p) => p.kind === "workspace" && p.slug === slug
    );
  if (stopFirstYes) {
    await playbooksRefuse(true);
    for (const slug of templates) {
      const pkg = await standing(slug);
      let said = "";
      if (pkg?.hasUpdate === true)
        try {
          const reply = await applyPackageUpdate(ctx, {
            slug,
            expectedVersion: pkg.latestVersion!,
            ...(await answers(slug)),
          });
          said = (reply as { warning?: string }).warning ?? "";
        } catch (err) {
          said = (err as Error).message;
        }
      stopped.set(
        slug,
        said !== "" && (await newPlaybooksMissing(slug)).length > 0
      );
      notes.push(`first yes ${slug}, stopped: ${said || "it finished"}`);
    }
    await playbooksRefuse(false);
  }
  for (const slug of needed) {
    const pkg = await standing(slug);
    if (pkg?.hasUpdate !== true) {
      notes.push(
        `update ${slug}: none offered after the start (${pkg?.installedVersion} → ${pkg?.latestVersion}${pkg?.reason ? `, ${pkg.reason}` : ""})`
      );
      try {
        await installTemplateFromCatalog(
          { userId: OWNER },
          { slug, workspaceId: spaces.get(slug)!.id }
        );
      } catch (err) {
        broken.set(slug, (err as Error).message);
      }
      continue;
    }
    try {
      const reply = await applyPackageUpdate(ctx, {
        slug,
        expectedVersion: pkg.latestVersion!,
        ...(await answers(slug)),
      });
      const warning = (reply as { warning?: string }).warning;
      if (warning) notes.push(`update ${slug}: ${warning}`);
    } catch (err) {
      broken.set(slug, (err as Error).message);
    }
  }
  if (stopFirstYes)
    for (const slug of templates)
      finishedAfterStop.set(
        slug,
        (await newPlaybooksMissing(slug)).length === 0
      );
  await lookAt("update", wanted);
  await readStates("updated");
  await readWho("updated");
  for (const slug of templates)
    for (const { row, playbook } of pausedIn(slug))
      if (wanted.has(row))
        pausedNow.set(row, await schedulesOf(spaces.get(slug)!, playbook));
  const updated = await photos();
  for (const [slug, photo] of updated) lastPhoto.set(slug, photo);
  for (const slug of templates)
    for (const { from, to, type } of leftEmpty.get(slug) ?? []) {
      const says = (m: Map<string, string>) =>
        [...m].some(([k, v]) =>
          // A menu item may take the word on its own: a type is read on types.
          type
            ? k.startsWith("type ") && v.startsWith(`["${to}"`)
            : k.endsWith(` ${to}`) || v.includes(`"${to}"`)
        );
      if (says(updated.get(slug)!) && !says(started.get(slug)!))
        writtenAnyway.push(`${slug}: "${from}" became "${to}"`);
    }
  if (twice) {
    const pageOne = new Map(asked);
    await secondVersion(wanted, updated);
    for (const [slug, labels] of pageOne) asked.set(slug, labels);
  }

  if (oldPod) {
    await birth();
    await installAll("live", unfinished);
    installed = await photos();
  }
  // 5. Another pod installs the new version new: what an update owes a space.
  await birth();
  await installAll("next", newUnfinished);
  const fresh = await photos();
  await readStates("new");
  await readWho("new");
  for (const slug of templates) {
    refreshed.set(
      slug,
      notRefreshed({
        installed: installed.get(slug)!,
        edited: edited.get(slug)!,
        updated: updated.get(slug)!,
        fresh: fresh.get(slug)!,
      })
    );
    promised.set(
      slug,
      promisedButAbsent(slug, fresh.get(slug)!, await knownTypes(q))
    );
  }

  for (const slug of templates)
    whole.set(slug, {
      beyond: beyondTypesAndFields(
        changes(edited.get(slug)!, started.get(slug)!),
        known
      ),
      widerAtStart: wider(edited.get(slug)!, started.get(slug)!, known),
      widerAtUpdate: wider(edited.get(slug)!, updated.get(slug)!, known),
    });
  report();
}

/** The table a person reads, in the log and in a file beside it. */
function report(): void {
  const word = (s: Seen | undefined, mark: string | undefined) =>
    !s ? "?" : `${s.kept ? "kept" : "LOST"}${mark ? ` [${mark}]` : ""}`;
  const lines = [
    "| Template | Edit | After a start | After the update |",
    "|---|---|---|---|",
    ...rows.map((row) => {
      const s = seen.get(row);
      if (putBack.has(row))
        return `| ${row.template} | ${say(row.edit)} | PUT BACK BY THE OLD SOFTWARE: ${putBack.get(row)} | |`;
      return refused.has(row)
        ? `| ${row.template} | ${say(row.edit)} | NOT MADE: ${refused.get(row)} | |`
        : `| ${row.template} | ${say(row.edit)} | ${word(s?.start, redOf(row).start)} | ${word(s?.update, redOf(row).update)} |`;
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
    "## New fields the start did not bring",
    ...[...notBrought].map(
      ([slug, missing]) =>
        `${slug}: ${missing.length} of ${newFieldsOf(slug).length} ${missing.join(", ")}`
    ),
    "",
    "## First installs that did not finish",
    ...[...unfinished].map(([slug, why]) => `${slug}: ${why}`),
    "",
    "## New version on a new pod: installs that did not finish",
    ...[...newUnfinished].map(([slug, why]) => `${slug}: ${why}`),
    "## New version on a new pod: listed but absent",
    ...[...promised].flatMap(([slug, a]) => a.map((x) => `${slug}: ${x}`)),
    "",
    "## What the update owed and did not bring",
    ...[...refreshed].flatMap(([slug, { owed, missing }]) => [
      `${slug}: ${missing.length} of ${owed}`,
      ...missing.map((m) => `  ${m.slice(0, 700)}`),
    ]),
    "",
    "## Written although the box was empty",
    ...writtenAnyway,
    "",
    "## Stopped, then finished by a second yes",
    ...[...stopped].map(
      ([slug, was]) =>
        `${slug}: stopped ${was}, finished ${finishedAfterStop.get(slug)}`
    ),
    "",
    "## Updates that did not finish",
    ...[...broken].map(([slug, why]) => `${slug}: ${why}`),
    "",
    "## Exact versions asked from the catalog",
    ...versionsAsked,
    "",
    "## A second new version, after a yes with every box empty",
    ...[...second].flatMap(([slug, s]) => [
      `second ${slug}: ${s.offered ? "offered" : "not offered"}, asked again ${s.again.length} of ${s.before}, folded ${s.folded}, other lines ${s.others.length}, new field ${s.field} ${s.byItself ? "came by itself" : "DID NOT COME"}, lost ${s.lost.length}${s.unfinished ? `, says: ${s.unfinished}` : ""}`,
      ...s.again.map((l) => `second ${slug} AGAIN: ${l}`),
      ...s.others.map((l) => `second ${slug} other: ${l}`),
      ...s.lost.map((l) => `second ${slug} LOST: ${l}`),
      ...(s.changed
        ? [
            `third ${slug}: the template changed ${s.changed.line}; asked: ${s.changed.open.join(" | ") || "nothing"}; folded ${s.changed.folded}`,
          ]
        : []),
    ]),
    "",
    `## The states of each path${boundHere ? " (the invoice's due dates were tied by the trial, not by the template)" : ""}`,
    ...pathStates,
    "",
    "## Paused schedules after the update",
    ...[...pausedNow].map(
      ([row, now]) =>
        `${say(row.edit)}: ${now.map((x) => `${x.state} ${x.cron}`).join(", ")}; asked: ${
          (pausedAsked.get(row) ?? []).map((c) => c.label).join(" / ") || "no"
        }`
    ),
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
  process.stdout.write(
    `\nTEMPLATE-EDITS-REPORT\n${text}\n${wrongAsk.map((w) => `wrong ask: ${w}\n`).join("")}END-REPORT\n`
  );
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

/**
 * The trial of one pod: the test file mocks its connection, and says which
 * rows it carries and what is still broken on the whole space.
 */
/**
 * A template comes for the FIRST time on a space whose pod no longer has one of
 * its types: the person had deleted it before. It never gave them that type,
 * so no later page may say that they removed it here.
 */
export function firstInstallAfterDelete(
  deleted: { template: string; kind: string },
  then: string
): void {
  rows = [];
  templates = [deleted.template, then];
  needed = withRequired();
  type Line = { label: string; note?: string; suggested?: boolean };
  const page: Line[] = [];
  let back = true;
  let said: string | undefined;
  beforeAll(async () => {
    onlyTheCatalogAnswers();
    await birth();
    const before = needed.filter((slug) => slug !== then);
    await installAll("live", unfinished, before);
    const { app } = spaces.get(deleted.template)!;
    const [type] = await q<{ id: string }>(
      `select id from profiles where slug = $1 and is_active`,
      [deleted.kind]
    );
    await app.profiles.delete({ id: type!.id });
    await start();
    await installAll("live", unfinished, [then]);
    await start();
    await catalogServes("next");
    await start();
    const plan = await getPackageUpdatePlan(then);
    page.push(
      ...((plan.spaces ?? []).flatMap((x) => x.choices ?? []) as Line[])
    );
    const pkg = await standingOf(then);
    if (pkg?.hasUpdate)
      said = (
        (await applyPackageUpdate(
          {
            db,
            authenticated: true,
            userId: OWNER,
          } as unknown as Context,
          {
            slug: then,
            expectedVersion: pkg.latestVersion!,
            ...(await answers(then)),
          }
        )) as { warning?: string }
      ).warning;
    back =
      (
        await q(`select 1 from profiles where slug = $1 and is_active`, [
          deleted.kind,
        ])
      ).length > 0;
    process.stdout.write(
      `\nFIRST-INSTALL ${then} without ${deleted.kind}\n${[
        ...[...unfinished].map(([slug, why]) => `install ${slug}: ${why}`),
        ...page.map(
          (l) => `line [${l.suggested ? "x" : " "}] ${l.label}${notedOn(l)}`
        ),
        `update: ${said ?? "finished"}`,
        `the type is ${back ? "back" : "still gone"}`,
      ].join("\n")}\nEND-FIRST-INSTALL\n`
    );
  }, 600_000);

  it("says of nothing else that it was removed here", () => {
    // True of the type the person deleted, and of that one alone.
    const isTheDeleted = (l: Line) =>
      l.label.toLowerCase() === `type "${deleted.kind}"` &&
      l.note?.replace(/\.$/, "") ===
        "Removed on this pod. A yes brings it back, also in the spaces that used it" &&
      !l.suggested;
    expect(
      page.filter(
        (l) => /^(You r|R)emoved/.test(l.note ?? "") && !isTheDeleted(l)
      )
    ).toEqual([]);
  });
  it("does not bring the deleted type back by itself", () => {
    expect(back).toBe(false);
  });
  it("finishes its update", () => {
    expect(said ?? "").not.toMatch(/not finished/i);
  });
}

/**
 * An overlay repeats a type of its base and says nothing of its path. It must
 * inherit it: `base` is on the pod with the path (`next`) or gets it later
 * (`live`, then its update). The overlay is made up here.
 */
export function overlaySilentOnPath(
  base: string,
  kind: string,
  starts: "live" | "next"
): void {
  const slug = "trial-overlay";
  const overlay = (version: number): Record<string, unknown> => {
    type P = { slug: string; lifecycle?: unknown; properties?: object[] };
    const type = structuredClone(
      (templateBody(base, "next").profiles as P[]).find((p) => p.slug === kind)!
    );
    // Its states as a plain list, as an overlay copied from the old base has.
    delete type.lifecycle;
    type.properties!.push(
      ...["a", "b"].slice(0, version).map((x) => ({
        slug: `trial-${x}`,
        label: `Trial ${x}`,
        valueType: "string",
        inputType: "text",
      }))
    );
    return {
      _meta: { slug, name: "Trial overlay" },
      workspaceName: "Trial overlay",
      workspaceSubtype: templateBody(base, "next").workspaceSubtype,
      profiles: [type],
      views: [],
      entityLinks: [],
      dependencies: [{ slug: base, relation: "compose", reason: "a trial" }],
    };
  };
  const serve = async (body: Record<string, unknown>) => {
    await q(
      `delete from cp_catalog_cache where kind = 'template' and slug = $1`,
      [slug]
    );
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, version, definition)
       values ($1,'template',$2,'Trial overlay',$3,$4::jsonb)`,
      [
        officialCatalogUrl(),
        slug,
        appliedPackageVersion(body as never),
        JSON.stringify(body),
      ]
    );
  };
  const path = async () =>
    stable(
      await q(
        `select d.slug as field, l.default_value as first, d.constraints
           from profile_properties l
           join profiles p on p.id = l.profile_id
           join property_defs d on d.id = l.property_def_id
          where p.slug = $1 and p.is_active and l.is_lifecycle`,
        [kind]
      )
    );
  const seenAt: Array<[string, string]> = [];
  const look = async (when: string) => {
    seenAt.push([when, await path()]);
    writeSync(1, `\nOVERLAY ${starts} ${when}: ${seenAt.at(-1)![1]}\n`);
  };
  const accept = async (which: string) => {
    const pkg = await standingOf(which);
    if (!pkg?.hasUpdate)
      return writeSync(1, `\nOVERLAY ${starts} ${which}: no update waits\n`);
    const plan = await getPackageUpdatePlan(which);
    const lines = (plan.spaces ?? []).flatMap((x) => x.choices ?? []);
    writeSync(
      1,
      `\nOVERLAY ${starts} ${which} asks: ${lines.map((l) => l.label).join(" | ") || "nothing"}\n`
    );
    const reply = (await applyPackageUpdate(
      { db, authenticated: true, userId: OWNER } as unknown as Context,
      {
        slug: which,
        expectedVersion: pkg.latestVersion!,
        acceptItems: lines.filter((l) => l.suggested).map((l) => l.id),
        shownItems: lines.map((l) => l.id),
      }
    )) as { warning?: string };
    writeSync(
      1,
      `\nOVERLAY ${starts} ${which} says: ${reply.warning ?? "done"}\n`
    );
  };
  it(`${kind}'s path, the base ${starts === "next" ? "having it first" : "getting it later"}`, async () => {
    onlyTheCatalogAnswers();
    rows = [];
    templates = [base];
    needed = withRequired();
    await birth();
    await installAll(starts, new Map());
    await start();
    await look("base installed");
    await serve(overlay(1));
    const reply = await installTemplateFromCatalog({ userId: OWNER }, { slug });
    expect(reply.workspaceId).toBe(spaces.get(base)!.id);
    writeSync(
      1,
      `\nOVERLAY ${starts} install says: ${reply.warning ?? "done"}\n`
    );
    await look("overlay installed");
    await start();
    await start();
    await look("two starts");
    if (starts === "live") {
      await catalogServes("next");
      await start();
      await look("start, the base's new version waiting");
      await accept(base);
      await look("base updated");
      await start();
      await look("start after it");
    }
    await serve(overlay(2));
    await start();
    await look("start, the overlay's new version waiting");
    await accept(slug);
    // The start may have taken it: the person applies it again, by the same door.
    const again = await installTemplateFromCatalog(
      { userId: OWNER },
      { slug, workspaceId: spaces.get(base)!.id }
    );
    writeSync(
      1,
      `\nOVERLAY ${starts} its second version says: ${again.warning ?? "done"}\n`
    );
    const fields = await q<{ slug: string }>(
      `select d.slug from property_defs d join profile_properties l on l.property_def_id = d.id
         join profiles p on p.id = l.profile_id
        where p.slug = $1 and d.slug like 'trial-%' order by 1`,
      [kind]
    );
    // Otherwise "the path is still there" would only say that nothing ran.
    expect(fields.map((f) => f.slug)).toEqual(["trial-a", "trial-b"]);
    await look("overlay updated");
    await start();
    await look("last start");
    const has = (v: string) => v !== "[]";
    const from = seenAt.findIndex(([, v]) => has(v));
    expect(from, "the base's path never came").toBeGreaterThanOrEqual(0);
    // Once there, the same path to the end: field, first status, categories.
    const full = seenAt[from]![1];
    expect(seenAt.slice(from).map(([when, v]) => [when, v])).toEqual(
      seenAt.slice(from).map(([when]) => [when, full])
    );
  }, 600_000);
}

/**
 * The fields of Synap's own types on a pod that ran before: what two starts of
 * the new software bring, take or leave. `takenOff`: a field the person takes
 * off just before, through the app.
 */
export function builtInFields(
  from: string,
  expected: { arrive: string[]; stayAway: string[] },
  takenOff?: { template: string; kind: string; field: string }
): void {
  const say = (line: string) =>
    writeSync(
      1,
      `\nBUILTIN ${from}${takenOff ? " (one taken off)" : ""} ${line}\n`
    );
  const fields = async () =>
    new Set(
      (
        await q<{ field: string }>(
          `select p.slug || '.' || d.slug as field
             from profile_properties l
             join profiles p on p.id = l.profile_id
             join property_defs d on d.id = l.property_def_id
            where p.scope::text ilike 'system' order by 1`
        )
      ).map((r) => r.field)
    );
  it(`${from}${takenOff ? `, ${takenOff.kind}.${takenOff.field} taken off` : ""}`, async () => {
    onlyTheCatalogAnswers();
    rows = [];
    templates = [];
    needed = [];
    oldPod = from;
    await openOldPod();
    if (takenOff)
      await make(spaces.get(takenOff.template)!, {
        do: "deleteField",
        kind: takenOff.kind,
        field: takenOff.field,
      } as EditRow["edit"]);
    const before = await fields();
    say(`before: ${before.size} fields`);
    say("start 1");
    await start();
    const once = await fields();
    say("start 2");
    await start();
    const after = await fields();
    say("end");
    const arrived = [...after].filter((f) => !before.has(f));
    const gone = [...before].filter((f) => !after.has(f));
    const [kept] = await q<{ shape: string }>(
      `select coalesce(settings->'builtinShape', 'null'::jsonb)::text as shape from pod_settings limit 1`
    );
    say(`arrived: ${arrived.join(", ") || "none"}`);
    say(`taken away: ${gone.join(", ") || "none"}`);
    say(
      `expected away: ${expected.stayAway.map((f) => `${f} ${after.has(f) ? "IS THERE" : "away"}`).join(", ")}`
    );
    say(`remembered: ${kept?.shape}`);
    expect(arrived.sort()).toEqual([...expected.arrive].sort());
    expect(gone).toEqual([]);
    expect(expected.stayAway.filter((f) => after.has(f))).toEqual([]);
    expect([...after]).toEqual([...once]);
  }, 600_000);
}

export function trial(
  theRows: EditRow[],
  wholeSpaceRed: Record<string, WholeSpaceRed>,
  opts: {
    stopFirstYes?: boolean;
    boxes?: "page" | "none" | "schedules";
    madeBefore?: boolean;
    /** Start from `fixtures/pods/<name>.json.gz`, saved by `makeOldPod`. */
    oldPod?: string;
    /** With it: what the old software put back is edited again, last. */
    redo?: boolean;
    /** Default: yes for an old pod. No: software and version come at once. */
    ownStart?: boolean;
    /** The new version runs every schedule three hours later. */
    laterHours?: boolean;
    /** The new version brings an invented type (`NEW_TYPE`, on Brand). */
    newType?: boolean;
    /** The new version says every text and colour another way. */
    everything?: boolean;
    /** Every box left empty, then one more new version. */
    twice?: boolean;
    /** Lines ticked too, by their text and note. */
    tick?: RegExp;
    /** The pod never kept the names a template gave. */
    noNames?: boolean;
  } = {}
): void {
  twice = opts.twice ?? false;
  tick = opts.tick;
  noNames = opts.noNames ?? false;
  boxes = opts.boxes ?? (twice ? "none" : "page");
  stopFirstYes = opts.stopFirstYes ?? false;
  madeBefore = opts.madeBefore ?? false;
  ownStart = opts.ownStart ?? !!(opts.madeBefore || opts.oldPod);
  oldPod = opts.oldPod;
  redo = opts.redo ?? false;
  runLater(opts.laterHours ?? false);
  bringNewType(opts.newType ?? false);
  sayEverythingAnew(opts.everything ?? false);
  rows = theRows;
  templates = [...new Set(rows.map((r) => r.template))];
  needed = withRequired();
  beforeAll(play, 600_000);

  it.runIf(twice)("the first page had lines to ask again", () => {
    expect([...second.values()].some((s) => s.before > 0)).toBe(true);
  });
  it("who runs the pod and owns the spaces is asked everything, once", (ctx) => {
    if (!asksOwners) ctx.skip();
    expect(updatesCompared).toBeGreaterThan(0);
    expect(wrongAsk).toEqual([]);
  });

  describe.each(templates)("%s: a person's edits", (slug) => {
    describe.each(rows.filter((r) => r.template === slug))(
      "$edit.do $edit",
      (row) => {
        it("was made", () => {
          expect(refused.get(row)).toBeUndefined();
        });
        it.for(["start", "update"] as const)(
          "is kept after the %s",
          (moment, ctx) => {
            // Lost before the new version came: not its doing.
            if (putBack.has(row)) ctx.skip();
            const s = seen.get(row)?.[moment];
            expect(s, "the edit was not made").toBeDefined();
            judge(
              s!.kept,
              redOf(row)[moment],
              `${say(row.edit)}: ${s!.was} → ${s!.now}`
            );
          }
        );
      }
    );

    it("an update never changes who reads the space; a new one follows the template", () => {
      expect(whoReads.get(`${slug} updated`)).toBe(
        whoReads.get(`${slug} edited`)
      );
      expect(whoReads.get(`${slug} new`)).toBe(
        (templateBody(slug, "next") as { workspaceVisibility?: string })
          .workspaceVisibility
      );
    });

    it("the first install finishes", () => {
      judge(
        !unfinished.has(slug),
        wholeSpaceRed[slug]?.installFinishes,
        unfinished.get(slug) ?? ""
      );
    });

    it.runIf(stopFirstYes)("a stopped yes is finished by a second one", () => {
      expect(stopped.get(slug), "the first yes was not stopped").toBe(true);
      expect(finishedAfterStop.get(slug)).toBe(true);
    });

    it("the new version installs whole on a new pod", () => {
      judge(
        !newUnfinished.has(slug),
        wholeSpaceRed[slug]?.newInstallFinishes,
        newUnfinished.get(slug) ?? ""
      );
      expect(promised.get(slug)).toEqual([]);
    });

    it.runIf(boxes === "page")(
      "the update brings all that nobody had edited",
      () => {
        const { missing } = refreshed.get(slug)!;
        judge(
          missing.length === 0,
          wholeSpaceRed[slug]?.updateBringsAll,
          missing.join("\n")
        );
      }
    );

    // At once, nobody can tell what is new: there it may be asked.
    it.runIf(ownStart || !(madeBefore || oldPod))(
      "a type or a field only the new version has arrives without a question",
      () => {
        const names = newNamesOf(slug);
        expect(
          (asked.get(slug) ?? []).filter((l) =>
            names.some((n) => (l.startsWith("Kind ") ? false : l.includes(n)))
          )
        ).toEqual([]);
        expect(notBrought.get(slug)).toEqual([]);
      }
    );
    it.runIf(opts.newType && slug === "brand-library")(
      "the new type is on the space after the update",
      () => {
        const on = [...(lastPhoto.get(slug)?.keys() ?? [])];
        expect(on).toContain(`type ${NEW_TYPE.slug}`);
        expect(on).toContain(`field ${NEW_TYPE.slug}.mood`);
      }
    );
    it.for(
      rows.flatMap((row) =>
        row.template === slug && row.edit.do === "archiveAutomation"
          ? [{ row, automation: row.edit.automation }]
          : []
      )
    )(
      "archived $automation stays away, and nobody is asked",
      ({ row, automation }, ctx) => {
        if (!seen.has(row)) ctx.skip();
        expect(
          (asked.get(slug) ?? []).filter((l) => l.includes(`"${automation}"`))
        ).toEqual([]);
      }
    );
    it.for(pausedIn(slug))(
      "the new hour of paused $playbook is offered, never taken alone",
      ({ row, playbook }, ctx) => {
        // Put back or not made: there is no pause to respect.
        if (!pausedNow.has(row)) ctx.skip();
        expect(pausedAsked.get(row)?.map((c) => !!c.suggested)).toEqual([
          false,
        ]);
        const now = pausedNow.get(row)!;
        expect(now.map((x) => x.state)).toEqual(["paused"]);
        const later = newHours(slug, playbook);
        expect(later).toHaveLength(1);
        if (boxes === "schedules") expect(now[0]!.cron).toBe(later[0]);
        else expect(now[0]!.cron).not.toBe(later[0]);
      }
    );
    it.runIf(boxes === "none")("a box left empty is not written", () => {
      if (wholeSpaceRed[slug]?.offersNames)
        expect(leftEmpty.get(slug), "no name was offered").toBeDefined();
      expect(writtenAnyway.filter((w) => w.startsWith(`${slug}:`))).toEqual([]);
    });

    it.runIf(twice)("a second version asks nothing again", () => {
      const s = second.get(slug);
      // Not offered: the start took the whole version, and nothing was asked.
      expect(s, "no second version came").toBeDefined();
      expect(s!.again).toEqual([]);
      expect(s!.byItself, `${s!.field} did not come`).toBe(true);
      expect(s!.lost).toEqual([]);
    });

    it.runIf(twice)("a line the template changes is asked again, alone", () => {
      const { changed } = second.get(slug)!;
      // No automation of this template was on the page: nothing to change.
      if (changed) expect(changed.open).toEqual([changed.line]);
    });

    it("a start still brings the new fields", () => {
      // Otherwise "nothing was lost" would only say that nothing ran.
      expect(notBrought.get(slug)).toEqual([]);
    });

    it("the accepted update finishes", () => {
      judge(
        !broken.has(slug),
        wholeSpaceRed[slug]?.updateFinishes,
        broken.get(slug) ?? ""
      );
    });

    it("a start adds only new types and new fields", () => {
      const { beyond } = whole.get(slug)!;
      judge(
        beyond.length === 0,
        wholeSpaceRed[slug]?.startAddsOnlyTypesAndFields,
        beyond.join("\n")
      );
    });

    it("nobody can read more, after the start nor after the update", () => {
      const { widerAtStart, widerAtUpdate } = whole.get(slug)!;
      judge(
        widerAtStart.length + widerAtUpdate.length === 0,
        wholeSpaceRed[slug]?.accessNeverWider,
        [...widerAtStart, ...widerAtUpdate].join("\n")
      );
    });
  });
}
