/**
 * TEMPLATE TEAM ROLES — the ready-made team roles a template ships (package
 * `teamRoles[]`; design: pod document 0c7c93e2, "Templates"), installed into
 * the pod's Roles list through the same repository door a person's role is
 * made by (`GrantRoleRepository`, behind `grantRoles.create`), with the same
 * width check (`assertNotWider`): an installer never ships a role wider than
 * their own, nor makes one wider that people hold where they do not manage
 * (`assertMayWidenHeld`).
 *
 * Per role, keyed by its key, ONE role per key in the pod (founder's layer
 * rule: an overlay adds to the base, never removes): a pack that ships the
 * key its base template ships adds to that role (`merged`), never a second.
 * A template only ever adds: hidden fields and permissions are unioned with
 * what the role has; un-hiding or narrowing is a person's change.
 *
 *   no role yet                       → made (`came_from` template)   created
 *   the template's, unchanged          → nothing                       unchanged
 *   the template's, the template moved → added to (holders follow)     updated
 *   a base template's, a pack's key     → added to, base's name kept   merged
 *   a person changed it               → kept; the update ASKS          asks
 *   its name is another role's        → not made, said                 name_taken
 * A role the template no longer ships is never removed (its holders keep
 * it). A hidden field (`cannotSee`) that names no real field is NAMED in the
 * result (`unknownFields`) and left out, never dropped in silence. Installed
 * once per pod: a role is pod-wide, whatever space the template lands in.
 */
import {
  db,
  GrantRoleRepository,
  isUniqueViolation,
  renewPersonGrants,
} from "@synap/database";
import type { GrantRoleRecord } from "@synap/database/schema";
import {
  HIDDEN_FIELDS,
  teamRoleBase,
  type TeamRoleActs,
} from "@synap-core/types/grants";
import { isPodAdmin } from "../utils/workspace-role.js";
import {
  assertMayWidenHeld,
  assertNotWider,
  type RoleWidth,
} from "./team-roles.js";
import {
  changedHiddenFields,
  queueReindexForHiddenFields,
  unknownHiddenFields,
  type UnknownHiddenField,
} from "./hidden-fields-reindex.js";

const VERBS = ["read", "create", "update", "delete"] as const;

/** A role as the template declares it (untrusted: parsed here). */
export interface TemplateTeamRoleDecl {
  key: string;
  label: { en: string } & Record<string, string | undefined>;
  can: Record<string, string[]>;
  cannotSee?: string[];
  acts?: { "record.delete"?: "never" | "asks_first" | "goes_ahead" };
}

export type TemplateTeamRoleStatus =
  | "created"
  | "updated"
  /** A pack added to its base template's role of the same key. */
  | "merged"
  | "unchanged"
  | "asks"
  | "name_taken"
  | "not_allowed"
  | "invalid"
  | "failed";

export interface TemplateTeamRoleOutcome {
  key: string;
  status: TemplateTeamRoleStatus;
  roleId?: string;
  /** Hidden fields the template names that are not real: left out, said. */
  unknownFields?: UnknownHiddenField[];
  message?: string;
}

/** The one parser: a malformed entry is reported, never installed. */
export function readTemplateTeamRoles(
  raw: readonly unknown[]
): Array<TemplateTeamRoleDecl | { key: string; invalid: string }> {
  return raw.map((entry, i) => {
    const r = entry as Partial<TemplateTeamRoleDecl> | null;
    const key = typeof r?.key === "string" && r.key ? r.key : `#${i}`;
    if (!r || typeof r !== "object" || key.startsWith("#"))
      return { key, invalid: "a role needs a key" };
    if (typeof r.label?.en !== "string" || !r.label.en.trim())
      return { key, invalid: "a role needs an English label" };
    if (!r.can || typeof r.can !== "object")
      return { key, invalid: "a role needs `can`" };
    for (const verbs of Object.values(r.can))
      if (
        !Array.isArray(verbs) ||
        verbs.some((v) => !(VERBS as readonly string[]).includes(v))
      )
        return { key, invalid: `\`can\` takes ${VERBS.join(", ")}` };
    return r as TemplateTeamRoleDecl;
  });
}

/** `can: {job: [read, update]}` → `entity.job.read`, `entity.job.update`. */
export function templateRolePermissions(
  can: TemplateTeamRoleDecl["can"]
): string[] {
  return Object.entries(can)
    .flatMap(([kind, verbs]) => verbs.map((v) => `entity.${kind}.${v}`))
    .sort();
}

/** Both lists, each item once, sorted. */
const union = (a: readonly string[], b: readonly string[]): string[] =>
  [...new Set([...a, ...b])].sort();

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length &&
  [...a].sort().every((x, i) => x === [...b].sort()[i]);

/** Does the stored role already say what the template says? */
function sameAsTemplate(
  row: GrantRoleRecord,
  want: {
    name: string;
    permissions: string[];
    acts: TeamRoleActs;
    cannotSee: string[];
  }
): boolean {
  return (
    row.name === want.name &&
    sameList(row.permissions, want.permissions) &&
    sameList(row.cannotSee ?? [], want.cannotSee) &&
    JSON.stringify(row.acts ?? {}) === JSON.stringify(want.acts)
  );
}

/** Is it the row that was read: nobody changed it since? */
const sameContent = (a: GrantRoleRecord, b: GrantRoleRecord): boolean =>
  a.cameFrom === b.cameFrom &&
  a.name === b.name &&
  sameList(a.permissions, b.permissions) &&
  sameList(a.cannotSee ?? [], b.cannotSee ?? []) &&
  JSON.stringify(a.acts ?? {}) === JSON.stringify(b.acts ?? {});

export async function applyTemplateTeamRoles(input: {
  userId: string;
  agentUserId?: string;
  templateSlug: string;
  teamRoles: readonly unknown[];
  /** What it would do, written nowhere: an update's lines before the yes. */
  dryRun?: boolean;
}): Promise<TemplateTeamRoleOutcome[]> {
  const decls = readTemplateTeamRoles(input.teamRoles);
  // A role is a person's to make (`grantRoles.create`): an AI never authors
  // one, and only a pod admin installs one.
  const allowed = !input.agentUserId && (await isPodAdmin(input.userId));
  const repo = new GrantRoleRepository(db);
  const outcomes: TemplateTeamRoleOutcome[] = [];
  const reindexKinds = new Set<string>();

  for (const decl of decls) {
    if ("invalid" in decl) {
      outcomes.push({
        key: decl.key,
        status: "invalid",
        message: decl.invalid,
      });
      continue;
    }
    if (!allowed) {
      outcomes.push({
        key: decl.key,
        status: "not_allowed",
        message: "A pod owner or admin installs a template's roles.",
      });
      continue;
    }
    try {
      // A declared hidden field is kept in the template, not applied, and
      // nobody is told about it, while hidden fields are off.
      const declaredHidden = HIDDEN_FIELDS.enabled
        ? (decl.cannotSee ?? [])
        : [];
      const unknown = await unknownHiddenFields(declaredHidden);
      const unknownSet = new Set(unknown.map((u) => u.field));
      const want = {
        name: decl.label.en.trim(),
        permissions: templateRolePermissions(decl.can),
        acts: (decl.acts ?? {}) as TeamRoleActs,
        cannotSee: declaredHidden.filter((f) => !unknownSet.has(f)),
      };
      const said = unknown.length > 0 ? { unknownFields: unknown } : {};
      // One role per key in the pod: a pack that ships a key its base
      // template ships too ADDS to the base's role (`merged`), never a second.
      const existing = await repo.findTemplateRoleByKey(
        decl.key,
        input.templateSlug
      );
      const overlay =
        !!existing && existing.templateSlug !== input.templateSlug;
      // A template only ever adds: what a role hides and what it may do are
      // unioned with what it has (un-hiding, or narrowing what a role may
      // do, is a person's change). An overlay keeps the base's name and
      // answers; the base's own update brings its name and answers.
      const target = existing
        ? {
            name: overlay ? existing.name : want.name,
            permissions: union(existing.permissions, want.permissions),
            acts: overlay ? ((existing.acts ?? {}) as TeamRoleActs) : want.acts,
            cannotSee: union(existing.cannotSee ?? [], want.cannotSee),
          }
        : want;
      const changed = overlay ? "merged" : "updated";
      if (existing && existing.cameFrom !== "template") {
        // A person changed it: theirs. The update asks, never overwrites.
        if (!sameAsTemplate(existing, target))
          outcomes.push({
            key: decl.key,
            status: "asks",
            roleId: existing.id,
            message: `"${existing.name}" was changed on this pod; the template's version was not applied. Change the role to take it.`,
            ...said,
          });
        else
          outcomes.push({
            key: decl.key,
            status: "unchanged",
            roleId: existing.id,
            ...said,
          });
        continue;
      }
      if (existing && sameAsTemplate(existing, target)) {
        outcomes.push({
          key: decl.key,
          status: "unchanged",
          roleId: existing.id,
          ...said,
        });
        continue;
      }
      const after: RoleWidth = {
        permissions: target.permissions,
        base: teamRoleBase(target.permissions),
        acts: target.acts,
        cannotSee: target.cannotSee,
      };
      await assertNotWider(input.userId, { kind: "pod" }, after);
      if (existing && input.dryRun)
        await assertMayWidenHeld(input.userId, existing, after);
      const content = {
        name: target.name,
        description: existing?.description ?? "",
        permissions: target.permissions,
        acts: target.acts,
        cannotSee: target.cannotSee,
      };
      if (input.dryRun) {
        outcomes.push({
          key: decl.key,
          status: existing ? changed : "created",
          ...(existing ? { roleId: existing.id } : {}),
          ...said,
        });
        continue;
      }
      const row = existing
        ? await db.transaction(async (tx) => {
            // Its row locked and read again, as every edit of a role.
            const roles = new GrantRoleRepository(tx);
            const now = await roles.lock({ id: existing.id }, "update");
            if (!now || !sameContent(now, existing))
              throw new Error(
                `"${existing.name}" was changed at the same moment. Update the template again.`
              );
            await assertNotWider(input.userId, { kind: "pod" }, after, tx);
            await assertMayWidenHeld(input.userId, now, after, tx);
            return roles.updateFromTemplate(input.userId, now.id, content);
          })
        : await repo.createFromTemplate(input.userId, {
            ...content,
            templateSlug: input.templateSlug,
            templateKey: decl.key,
          });
      for (const kind of changedHiddenFields(
        existing?.cannotSee ?? [],
        target.cannotSee
      ))
        reindexKinds.add(kind);
      outcomes.push({
        key: decl.key,
        status: existing ? changed : "created",
        ...(row ? { roleId: row.id } : {}),
        ...said,
      });
    } catch (err) {
      outcomes.push({
        key: decl.key,
        status: isUniqueViolation(err) ? "name_taken" : "failed",
        message: isUniqueViolation(err)
          ? `Another role is already called "${decl.label.en}".`
          : err instanceof Error
            ? err.message
            : String(err),
      });
    }
  }
  // What search and recall read leaves out what the new roles hide.
  if (reindexKinds.size > 0)
    await queueReindexForHiddenFields([...reindexKinds]);
  await renewPersonGrants(db);
  return outcomes;
}
