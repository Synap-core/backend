/**
 * SEVERAL WAYS TO CONNECT ONE TOOL — the rows (design 26e884d9, founder-approved
 * 8 Dec 2026, slice M1; migration 0491).
 *
 * A capability tool that declares `methods[]` (Synap's App through the broker,
 * your own App key, a personal token) installs as:
 *   - ONE anchor row: the tool's name, governance (`approved`), grants and verb
 *     catalog; the target of its create proposal; no credentialRef, `methodOf`
 *     NULL;
 *   - ONE row per method: that method's credentialRef, binding and config
 *     (the method's `config` laid over the tool's), `methodOf` = the anchor's
 *     id, `authMethod` = the method key. Its name is `<tool>:<key>`, so a name
 *     lookup finds the anchor alone. It is born unapproved and holds no grant:
 *     the gate runs on the anchor (the dispatcher's method pick, slice M2).
 *
 * The rows are written HERE only, by the three doors that create a tool:
 * `tools.create` (granted), its `tool/create` approval executor (proposed),
 * and the installer's re-apply onto an existing anchor.
 */

import { z } from "zod";
import { and, db, eq, inArray, isNull } from "@synap/database";
import { tools as toolsTable } from "@synap/database/schema";
import {
  AUTH_METHOD_KEY_RE,
  TOOL_AUTH_METHOD_ACTS,
  toolAuthBindingSchema,
  toolAuthMethods,
  type CapabilityAuthToolSource,
  type ToolAuthBinding,
} from "@synap-core/types/capability-manifest";
import { lockTools } from "../tools/lock-tools.js";
import { mergePreservingExisting } from "./capability-drift.js";
import { fillEmptyMarks } from "./shared-key-marks.js";
import {
  markAfterTemplate,
  standingMark,
  vouchedByWriter,
  type TargetWriter,
} from "./shared-key-target.js";

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** One method row to write, as `tools.create` takes it and its proposal stores it. */
export const toolMethodRowSpecSchema = z.object({
  key: z.string().regex(AUTH_METHOD_KEY_RE),
  label: z.string().nullable().default(null),
  credentialRef: z.string().min(1),
  authBinding: toolAuthBindingSchema.default("static"),
  /** The row's config: the method's own config laid over the tool's. */
  config: z.record(z.string(), z.unknown()).default({}),
  acts: z.enum(TOOL_AUTH_METHOD_ACTS).nullable().default(null),
  gives: z.array(z.string()).default([]),
  podWide: z.boolean().default(false),
  /** Its place in the tool's preference, 0 = most preferred. */
  rank: z.number().int().min(0),
});
export type ToolMethodRowSpec = z.infer<typeof toolMethodRowSpecSchema>;

/** The name of a method row: never the anchor's, so a name lookup finds the anchor alone. */
export function toolMethodRowName(anchorName: string, key: string): string {
  return `${anchorName}:${key}`;
}

/**
 * The method rows a definition tool asks for, most preferred first; `null`
 * for a tool with no `methods[]` (a plain tool is its own one row).
 * `resolveRef` turns a template-local `vault[].ref` into the created
 * `vault://<id>` (the same remap a plain tool's credentialRef gets).
 */
export function toolMethodRowSpecs(
  t: CapabilityAuthToolSource & { config?: Record<string, unknown> },
  resolveRef: (ref: string) => string
): ToolMethodRowSpec[] | null {
  if (t.methods === undefined) return null;
  return toolAuthMethods(t).flatMap((m, rank) =>
    m.credentialRef
      ? [
          {
            key: m.key,
            label: m.label,
            credentialRef: resolveRef(m.credentialRef),
            authBinding: m.binding,
            config: { ...(t.config ?? {}), ...(m.config ?? {}) },
            acts: m.acts,
            gives: m.gives,
            podWide: m.podWide,
            rank,
          },
        ]
      : []
  );
}

/** What a method row copies from its anchor. */
export interface ToolMethodAnchor {
  id: string;
  name: string;
  kind: string;
  description: string | null;
  executor: string;
  workspaceId: string | null;
  createdBy: string;
  agentUserId: string | null;
}

/** The descriptive part of a method row, under `metadata.authMethod`. */
function methodMetadata(m: ToolMethodRowSpec): Record<string, unknown> {
  return {
    authMethod: {
      key: m.key,
      label: m.label,
      acts: m.acts,
      gives: m.gives,
      podWide: m.podWide,
      rank: m.rank,
    },
  };
}

/**
 * Write (or converge) the anchor's method rows. A method already written for
 * this anchor is found by its key; otherwise a row in the anchor's scope that
 * already holds the method's credentialRef (the bare provider tool a connect
 * materialised, or a plain tool of an earlier version) is adopted, as a plain
 * tool's install adopts it. A row that is ANOTHER anchor's method is never
 * taken: refused, naming it. A method the definition no longer declares is
 * left in place (additive, like the verb catalog).
 *
 * On a converge the template's config fills only new keys (runtime values
 * win) and the binding is left alone: after install it is the owner's.
 *
 * `by` is who writes them (`shared-key-target.ts`), read before a transaction.
 * `brings`: the kind and executor the definition names, when the anchor was
 * there before it; `by` stands behind a row only when it has them.
 */
export async function writeToolMethodRows(
  database: DbOrTx,
  anchor: ToolMethodAnchor,
  specs: readonly ToolMethodRowSpec[],
  by: TargetWriter,
  brings: Pick<ToolMethodAnchor, "kind" | "executor"> = anchor
): Promise<void> {
  const scope = anchor.workspaceId
    ? eq(toolsTable.workspaceId, anchor.workspaceId)
    : isNull(toolsTable.workspaceId);
  for (const m of specs) {
    const [byKey] = await database
      .select()
      .from(toolsTable)
      .where(
        and(
          eq(toolsTable.methodOf, anchor.id),
          eq(toolsTable.authMethod, m.key)
        )
      )
      .limit(1);
    const [byRef] = byKey
      ? [undefined]
      : await database
          .select()
          .from(toolsTable)
          .where(and(eq(toolsTable.credentialRef, m.credentialRef), scope))
          .limit(1);
    if (byRef && byRef.methodOf && byRef.methodOf !== anchor.id) {
      throw new Error(
        `Tool "${anchor.name}" method "${m.key}": its credential ${m.credentialRef} is already the "${byRef.name}" way to connect another tool. One credential serves one tool's method; remove one of them first.`
      );
    }
    const existing = byKey ?? byRef;
    const name = toolMethodRowName(anchor.name, m.key);
    const template = {
      credentialRef: m.credentialRef,
      config: m.config,
      executor: brings.executor,
      kind: brings.kind,
    };
    if (existing) {
      await (database as unknown as typeof db).transaction(async (tx) => {
        const rows = await lockTools(tx, [anchor.id, existing.id]);
        const locked = rows.find((r) => r.id === existing.id);
        if (!locked) return;
        const target = {
          kind: anchor.kind as (typeof toolsTable.$inferInsert)["kind"],
          credentialRef: m.credentialRef,
          config: mergePreservingExisting(
            m.config,
            (locked.config ?? {}) as Record<string, unknown>
          ),
        };
        const [written] = await tx
          .update(toolsTable)
          .set({
            name,
            description: m.label ?? anchor.description,
            methodOf: anchor.id,
            authMethod: m.key,
            ...target,
            targetVouchedBy: await standingMark(tx, locked, {
              ...locked,
              ...target,
            }),
            metadata: {
              ...((locked.metadata ?? {}) as Record<string, unknown>),
              ...methodMetadata(m),
            },
            updatedAt: new Date(),
          })
          .where(eq(toolsTable.id, locked.id))
          .returning();
        await tx
          .update(toolsTable)
          .set({ targetVouchedBy: markAfterTemplate(by, written!, template) })
          .where(eq(toolsTable.id, locked.id));
      });
      continue;
    }
    await database.insert(toolsTable).values({
      workspaceId: anchor.workspaceId,
      createdBy: anchor.createdBy,
      agentUserId: anchor.agentUserId,
      name,
      description: m.label ?? anchor.description,
      kind: anchor.kind as (typeof toolsTable.$inferInsert)["kind"],
      credentialRef: m.credentialRef,
      authBinding: m.authBinding satisfies ToolAuthBinding,
      executor: anchor.executor as (typeof toolsTable.$inferInsert)["executor"],
      config: m.config,
      metadata: methodMetadata(m),
      targetVouchedBy: vouchedByWriter(by, template),
      methodOf: anchor.id,
      authMethod: m.key,
    });
  }
}

/**
 * The plain tools (no anchor: `methodOf` NULL) in the anchor's scope that hold
 * one of `specs`' credentials AND are turned on: the rows `writeToolMethodRows`
 * is about to adopt as ways to connect. Read it BEFORE the write, while they
 * are still plain tools.
 *
 * An update that moves a plain tool to several ways to connect writes a NEW
 * anchor, born off (the applier's rule), and adopts the old row as a way: the
 * tool a person had turned on went off, every verb refused "Connected, but its
 * actions are off" (finding f7f51e2e, nango-google 16 Dec 2026). The approval
 * belongs to the credential's tool, not to the row id: `carryApprovalToAnchor`
 * hands it to the anchor. Nothing new is turned on by it: the same credential
 * was already on, by a person (only a person turns a tool on).
 */
export async function approvedPlainToolsAdoptedBy(
  database: DbOrTx,
  workspaceId: string | null,
  specs: readonly ToolMethodRowSpec[]
): Promise<string[]> {
  const refs = [...new Set(specs.map((m) => m.credentialRef))];
  if (refs.length === 0) return [];
  const rows = await database
    .select({ id: toolsTable.id })
    .from(toolsTable)
    .where(
      and(
        inArray(toolsTable.credentialRef, refs),
        isNull(toolsTable.methodOf),
        eq(toolsTable.approved, true),
        workspaceId
          ? eq(toolsTable.workspaceId, workspaceId)
          : isNull(toolsTable.workspaceId)
      )
    );
  return rows.map((r) => r.id);
}

/**
 * Turn the anchor on when a tool it adopted as a way to connect was on
 * (`approvedPlainToolsAdoptedBy`, read before the adoption). Only ever ON, and
 * only an anchor that is off: an anchor already on is left alone. The adopted
 * row keeps its own flag (the gate reads the anchor; setting it would change
 * nothing a call reads). Returns whether the anchor was turned on.
 */
export async function carryApprovalToAnchor(
  database: DbOrTx,
  anchorId: string,
  approvedPredecessorIds: readonly string[]
): Promise<boolean> {
  if (approvedPredecessorIds.length === 0) return false;
  // Read while the anchor is still off: nobody stood behind its address.
  await fillEmptyMarks(database, { tools: [anchorId], servers: [] });
  const updated = await database
    .update(toolsTable)
    .set({ approved: true, updatedAt: new Date() })
    .where(and(eq(toolsTable.id, anchorId), eq(toolsTable.approved, false)))
    .returning({ id: toolsTable.id });
  return updated.length > 0;
}
