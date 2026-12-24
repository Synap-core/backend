/**
 * Capability CONTAINER identity — the ONE resolver for a container's address.
 *
 * A container has no remote object to point at, so its identity is its
 * TERRAFORM ADDRESS: `(templateKey, scope)` — the template it was instantiated
 * from, within a workspace (NULL = pod-wide). Migration 0242 promoted that from
 * a `metadata.templateKey` stamp to a real column with a PARTIAL unique index
 * (`capabilities_template_key_scope_uq`, `WHERE template_key IS NOT NULL`).
 *
 * That index makes a bare `db.insert(capabilities)` crash-prone: two containers
 * at the same address now raise 23505 instead of silently duplicating. In the
 * proposal executor that would throw BEFORE `proposals.status` is updated,
 * leaving an opaque 500 and a proposal that can never be approved — strictly
 * worse than the duplicate the index replaced. Every container-creating door
 * therefore goes through `resolveOrCreateContainer`, which resolves the address
 * first and treats a lost race as a resolve rather than an error.
 */
import {
  and,
  drizzleSql,
  eq,
  isNull,
  or,
  ownerAndActor,
} from "@synap/database";
import type { db as Db } from "@synap/database";
// Tables come from the schema entrypoint, operators/db from the barrel — the
// convention every router here already follows.
import { capabilities } from "@synap/database/schema";
import type { CapabilityRow } from "@synap/database/schema";

type DbLike = typeof Db;

/** `NULL workspace_id` = pod-wide, and it participates in uniqueness. */
export function containerScopeWhere(workspaceId: string | null | undefined) {
  return workspaceId
    ? eq(capabilities.workspaceId, workspaceId)
    : isNull(capabilities.workspaceId);
}

/** Synap's own catalog, as recorded on what it installed. */
export const SYNAP_CATALOG = "synap";
/** The container metadata key that records the catalog it came from. */
export const CATALOG_SOURCE_KEY = "catalogSource";

/**
 * Is a container from this catalog? A person's own definition, and a record
 * written before the source was kept, count as Synap's: only a catalog a
 * person added is told apart.
 */
export function isFromCatalog(
  container: { metadata: unknown },
  source: string | null | undefined
): boolean {
  const recorded = (container.metadata as Record<string, unknown> | null)?.[
    CATALOG_SOURCE_KEY
  ];
  return (
    (typeof recorded === "string" ? recorded : SYNAP_CATALOG) ===
    (source ?? SYNAP_CATALOG)
  );
}

/** The containers installed from this template key, whatever their scope. */
export function installedFromKeyWhere(templateKey: string) {
  return or(
    eq(capabilities.templateKey, templateKey),
    // One stamped before the column (0242) was filled.
    and(
      isNull(capabilities.templateKey),
      drizzleSql`${capabilities.metadata}->>'templateKey' = ${templateKey}`
    )
  );
}

/**
 * The container at an ADDRESS: its template key, from its catalog (`source`),
 * in a scope. A name is a display string: only a container made by hand, with
 * no template key, is looked up by it.
 */
export async function findContainerByAddress(
  db: DbLike,
  args: {
    templateKey?: string | null;
    name?: string | null;
    workspaceId?: string | null;
    source?: string | null;
  }
): Promise<CapabilityRow | undefined> {
  const scope = containerScopeWhere(args.workspaceId);
  if (args.templateKey) {
    // One by its column, or one from before it (the column wins).
    const found = (await db
      .select()
      .from(capabilities)
      .where(and(installedFromKeyWhere(args.templateKey), scope))
      .limit(2)) as CapabilityRow[];
    const byAddress =
      found.find((c) => c.templateKey === args.templateKey) ?? found[0];
    return byAddress && isFromCatalog(byAddress, args.source)
      ? byAddress
      : undefined;
  }
  if (!args.name) return undefined;
  const [byName] = await db
    .select()
    .from(capabilities)
    .where(and(eq(capabilities.name, args.name), scope))
    .limit(1);
  return byName as CapabilityRow | undefined;
}

/**
 * Is the capability a package builds on, or requires, here? One from the
 * package's own catalog counts, and so does Synap's.
 */
export async function findInstalledFor(
  db: DbLike,
  args: {
    templateKey: string;
    workspaceId: string | null;
    /** The catalog of the package that asks. */
    source: string | null | undefined;
  }
): Promise<CapabilityRow | undefined> {
  const own = await findContainerByAddress(db, args);
  return own || !args.source || args.source === SYNAP_CATALOG
    ? own
    : findContainerByAddress(db, { ...args, source: SYNAP_CATALOG });
}

export type ContainerInsert = {
  workspaceId: string | null;
  /** Who writes it: an agent id is stored as its person (`ownerAndActor`). */
  createdBy: string;
  agentUserId?: string | null;
  name: string;
  description?: string | null;
  templateKey?: string | null;
  metadata?: Record<string, unknown>;
};

const recordedSource = (metadata: Record<string, unknown> | undefined) => {
  const source = metadata?.[CATALOG_SOURCE_KEY];
  return typeof source === "string" ? source : null;
};

/**
 * The ONE container-creating door. Resolve-then-insert is TOCTOU on its own, so
 * the insert is `onConflictDoNothing` and a swallowed conflict re-reads the
 * address — the row the winner just wrote. `status` tells the caller which
 * happened; no door needs to know about 23505.
 */
export async function resolveOrCreateContainer(
  db: DbLike,
  values: ContainerInsert
): Promise<{ container: CapabilityRow; status: "created" | "reused" }> {
  const existing = await findContainerByAddress(db, {
    templateKey: values.templateKey,
    name: values.name,
    workspaceId: values.workspaceId,
    source: recordedSource(values.metadata),
  });
  if (existing) return { container: existing, status: "reused" };

  const owner = await ownerAndActor(db, values.createdBy, values.agentUserId);
  const [inserted] = await db
    .insert(capabilities)
    .values({
      workspaceId: values.workspaceId,
      createdBy: owner.ownerId,
      agentUserId: owner.agentUserId,
      name: values.name,
      description: values.description ?? undefined,
      templateKey: values.templateKey ?? null,
      ...(values.metadata ? { metadata: values.metadata } : {}),
    })
    .onConflictDoNothing()
    .returning();
  if (inserted)
    return { container: inserted as CapabilityRow, status: "created" };

  // Lost the race on the address index — the winner's row IS the answer.
  const raced = await findContainerByAddress(db, {
    templateKey: values.templateKey,
    name: values.name,
    workspaceId: values.workspaceId,
    source: recordedSource(values.metadata),
  });
  if (raced) return { container: raced, status: "reused" };
  throw new Error(
    `capability container insert conflicted at address (${values.templateKey ?? "—"}, ${values.workspaceId ?? "pod-wide"}) but no row resolves there`
  );
}
