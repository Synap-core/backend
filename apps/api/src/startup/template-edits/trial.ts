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
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERSION_MANIFEST,
  db,
  ensureSystemProfiles,
  ProfileRepository,
  runConversions,
  sql as podSql,
} from "@synap/database";
import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { runStartupHooks } from "../../startup-hooks.js";
import { BOOT_CONVERSION_OPTIONS } from "../boot-status.js";
import { installTemplateFromCatalog } from "../../../../../packages/api/src/routers/workspaces.js";
import { applyPackageUpdate } from "../../../../../packages/api/src/services/package-updates/apply.js";
import { listInstalledPackages } from "../../../../../packages/api/src/services/package-updates/standing.js";
import type { Context } from "../../../../../packages/api/src/types/context.js";
import type { EditRow, WholeSpaceRed } from "./edits.js";
import { migrate, q } from "./pod-database.js";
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
  type Space,
} from "./harness.js";

const OWNER = randomUUID();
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

async function catalogServes(which: "live" | "next"): Promise<void> {
  for (const slug of needed) {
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
        // A catalog version is a content hash; only its prefix matters here.
        `h-${which}`,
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
/** New fields the start did not bring: it did not do its work on the space. */
const notBrought = new Map<string, string[]>();
/** Templates whose first install said it did not finish, and why. */
const unfinished = new Map<string, string>();
/**
 * The interrupted trial: the first yes stops half way (no playbook can be
 * written), then a second yes. Whether each happened, per template.
 */
let stopFirstYes = false;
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

async function play(): Promise<void> {
  // Nothing outside answers: a start and an update must not depend on it.
  vi.stubGlobal("fetch", async () => {
    throw new Error("no network in this test");
  });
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
  for (const slug of needed) {
    let reply = await installTemplateFromCatalog({ userId: OWNER }, { slug });
    if (reply.warning) {
      unfinished.set(slug, reply.warning);
      // What the reply tells the person to do.
      notes.push(`install ${slug}, first time: ${reply.warning}`);
      reply = await installTemplateFromCatalog({ userId: OWNER }, { slug });
      if (reply.warning) notes.push(`install ${slug}, again: ${reply.warning}`);
    }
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
  for (const row of rows) {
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
    for (const slug of templates)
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
  for (const slug of templates)
    notBrought.set(
      slug,
      newFieldsOf(slug).filter((f) => !started.get(slug)!.has(`field ${f}`))
    );

  // 4. A person accepts, with nothing ticked.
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
  const updated = await photos();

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
    "## New fields the start did not bring",
    ...[...notBrought].map(
      ([slug, missing]) =>
        `${slug}: ${missing.length} of ${newFieldsOf(slug).length} ${missing.join(", ")}`
    ),
    "",
    "## First installs that did not finish",
    ...[...unfinished].map(([slug, why]) => `${slug}: ${why}`),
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

/**
 * The trial of one pod: the test file mocks its connection, and says which
 * rows it carries and what is still broken on the whole space.
 */
export function trial(
  theRows: EditRow[],
  wholeSpaceRed: Record<string, WholeSpaceRed>,
  opts: { stopFirstYes?: boolean } = {}
): void {
  stopFirstYes = opts.stopFirstYes ?? false;
  rows = theRows;
  templates = [...new Set(rows.map((r) => r.template))];
  needed = withRequired();
  beforeAll(play, 600_000);

  describe.each(templates)("%s: a person's edits", (slug) => {
    describe.each(rows.filter((r) => r.template === slug))(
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
