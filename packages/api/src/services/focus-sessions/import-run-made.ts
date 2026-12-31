/**
 * What an import run MADE, for its result page (decision 99b638b1, "Home =
 * result page + one invitation"): the records its approved proposals created,
 * counted by kind; the projects and views they made, as doors; and the ONE
 * invitation to have an AI draw the vault's home. No bento is drawn by
 * default: the invitation runs the pod's "Make a surface" playbook through the
 * one run door (`playbooks.run`) with what to make, anchored to the import's
 * space; a pod without that playbook gets no invitation (OMIT).
 *
 * Two bounded reads, run together, aggregated in the database (never the
 * graph's operations sent over the wire):
 *   1. per kind, the create_entity ops of the run's APPROVED proposals whose
 *      `data.materialized.byOp[ref]` names an entity this run created;
 *   2. per approved proposal carrying a `vaultStructure`, its projects and
 *      views with what each became (`byOp[ref].projectId` / `viewId`).
 * Then the playbook, by its key, among the active playbooks the caller sees.
 *
 * `null` when no proposal of the run is approved yet (nothing made).
 */
import {
  db,
  and,
  eq,
  drizzleSql,
  playbooks,
  proposals,
  personalRequestVisibleWhere,
} from "@synap/database";
import { readVaultStructure } from "@synap-core/types/imports";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import { rowsOf } from "../../utils/execute-rows.js";

/** The key of the playbook the invitation runs, in the template that ships it. */
const HOME_PLAYBOOK_KEY = "make-a-surface";
/**
 * Its name, for a pod that made it by hand before a template shipped it: that
 * one has no key. Remove this once no pod holds such a copy.
 */
const HOME_PLAYBOOK_NAME = "Make a surface";
/** Kinds listed on the result page (the rest are summed into the total). */
const KINDS_MAX = 50;

/** The active playbook the caller sees that makes a Home: the keyed one first. */
export async function findHomePlaybook(
  database: Pick<typeof db, "select">,
  userId: string
): Promise<string | null> {
  const key = drizzleSql`${playbooks.metadata} #>> '{marketSource,key}'`;
  const [row] = await database
    .select({ id: playbooks.id })
    .from(playbooks)
    .where(
      and(
        scopedDb(AccessContext.operator({ userId })).predicate(playbooks),
        eq(playbooks.status, "active"),
        drizzleSql`(${key} = ${HOME_PLAYBOOK_KEY} or lower(${playbooks.name}) = lower(${HOME_PLAYBOOK_NAME}))`
      )
    )
    .orderBy(
      drizzleSql`(${key} is not distinct from ${HOME_PLAYBOOK_KEY}) desc`,
      playbooks.createdAt
    )
    .limit(1);
  return row?.id ?? null;
}

export interface ImportRunMade {
  /** Records created by the run, all kinds. */
  total: number;
  byKind: Array<{ kind: string; n: number }>;
  projects: Array<{ id: string; name: string; reused: boolean }>;
  views: Array<{ id: string; name: string; viewType: string }>;
  /** The import's space (where its home is made), when it had one. */
  workspaceId: string | null;
  /** The ONE invitation: run this playbook with these params. */
  homeInvite: { playbookId: string; params: { what: string } } | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export async function readImportRunMade(args: {
  sessionId: string;
  userId: string;
  sessionTitle: string | null;
  database?: typeof db;
}): Promise<ImportRunMade | null> {
  const database = args.database ?? db;
  const approved = and(
    eq(proposals.sessionId, args.sessionId),
    personalRequestVisibleWhere(args.userId),
    eq(proposals.status, "approved")
  );
  const [kindResult, structureRows] = await Promise.all([
    database.execute(drizzleSql`
      SELECT op ->> 'profileSlug' AS "kind", count(*)::int AS "n"
        FROM ${proposals}
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(${proposals.data} -> 'operations') = 'array'
               THEN ${proposals.data} -> 'operations' ELSE '[]'::jsonb END
        ) AS op
       WHERE ${proposals.sessionId} = ${args.sessionId}
         AND ${personalRequestVisibleWhere(args.userId)}
         AND ${proposals.status} = 'approved'
         AND op ->> 'op' = 'create_entity'
         AND ${proposals.data} #> ARRAY['materialized', 'byOp', op ->> 'ref', 'entityId'] IS NOT NULL
         AND coalesce(${proposals.data} #>> ARRAY['materialized', 'byOp', op ->> 'ref', 'linked'], 'false') <> 'true'
       GROUP BY 1
       ORDER BY 2 DESC, 1`),
    database
      .select({
        workspaceId: proposals.workspaceId,
        vaultStructure: drizzleSql<unknown>`${proposals.data} -> 'vaultStructure'`,
        made: drizzleSql<unknown>`(
          SELECT jsonb_object_agg(e.key, e.value)
          FROM jsonb_each(${proposals.data} #> '{materialized,byOp}') AS e
          WHERE e.value ->> 'op' IN ('create_project', 'create_view')
        )`,
      })
      .from(proposals)
      .where(approved),
  ]);
  const kindRows = rowsOf<{ kind: string | null; n: number | string }>(
    kindResult
  ).filter((r): r is { kind: string; n: number | string } => !!r.kind);
  if (kindRows.length === 0 && structureRows.length === 0) return null;

  const projects: ImportRunMade["projects"] = [];
  const views: ImportRunMade["views"] = [];
  let workspaceId: string | null = null;
  for (const row of structureRows) {
    workspaceId ??= row.workspaceId ?? null;
    const structure = readVaultStructure({
      vaultStructure: row.vaultStructure,
    });
    const made = isRecord(row.made) ? row.made : {};
    for (const p of structure?.projects ?? []) {
      const rec = made[p.ref];
      if (isRecord(rec) && typeof rec.projectId === "string")
        projects.push({
          id: rec.projectId,
          name: p.name,
          reused: rec.linked === true,
        });
    }
    for (const v of structure?.views ?? []) {
      const rec = made[v.ref];
      if (isRecord(rec) && typeof rec.viewId === "string")
        views.push({ id: rec.viewId, name: v.name, viewType: v.viewType });
    }
  }
  const total = kindRows.reduce((sum, r) => sum + Number(r.n), 0);
  const byKind = kindRows
    .slice(0, KINDS_MAX)
    .map((r) => ({ kind: r.kind, n: Number(r.n) }));

  // The invitation: the pod's "Make a surface" playbook, when the caller sees
  // an active one, asked to make the home of THIS import's space.
  const playbookId =
    total > 0 && workspaceId
      ? await findHomePlaybook(database, args.userId)
      : null;
  const kindsLine = byKind
    .slice(0, 8)
    .map((k) => `${k.n} ${k.kind}`)
    .join(", ");
  const what = [
    `The Home of the space ${workspaceId} for the vault imported in run ${args.sessionTitle ?? args.sessionId} (session ${args.sessionId}).`,
    `It made ${total} records (${kindsLine}).`,
    projects.length
      ? `Projects: ${projects.map((p) => `${p.name} (${p.id})`).join(", ")}.`
      : "",
    views.length
      ? `Views: ${views.map((v) => `${v.name} (${v.id})`).join(", ")}.`
      : "",
    "Pick the body with the choice rule, reuse these views, anchor it to the space, and leave it for the person to set as the space's Home.",
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 4000);
  return {
    total,
    byKind,
    projects,
    views,
    workspaceId,
    homeInvite: playbookId ? { playbookId, params: { what } } : null,
  };
}
