/**
 * Test harness: a PGlite database holding the tables the lifecycle doors touch,
 * built FROM the drizzle schema (so a declared column is always present) plus
 * the 0319 migration (its CHECKs and the one-lifecycle unique index).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../schema/index.js";

const MIGRATION_0319 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../migrations/0319_lifecycle_columns.sql"
  ),
  "utf8"
);

export function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    const type = c.getSQLType();
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (Array.isArray(d)) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d)}'`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    const nn = c.notNull && !c.primary ? " not null" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${nn}${def}`;
  });
  const pk = cfg.primaryKeys[0];
  if (pk)
    columns.push(
      `primary key (${pk.columns.map((c) => `"${c.name}"`).join(", ")})`
    );
  return `create table if not exists "${cfg.name}" (${columns.join(", ")});`;
}

export async function makeLifecyclePglite() {
  const pg = new PGlite();
  for (const t of [
    schema.profiles,
    schema.propertyDefs,
    schema.profileProperties,
    schema.entities,
    schema.entityFacets,
    schema.lifecycleTransitionOutbox,
    schema.proposals,
    // A proposal's review owes its fact here (`transitionProposal`, E-β2).
    schema.eventOutbox,
  ]) {
    await pg.exec(ddlFor(t as unknown as PgTable));
  }
  // Bare stand-ins for the tables profile RESOLUTION's visibility predicate
  // names (no rows: system-scoped profiles resolve without them).
  await pg.exec(`
    create table if not exists workspace_members (workspace_id uuid, user_id text, role text);
    create table if not exists workspaces (id uuid primary key, owner_id text, settings jsonb);
    create table if not exists pod_members (user_id text, removed_at timestamptz);
    create table if not exists project_members (user_id text, role text);
    create table if not exists users (id text primary key, user_type text, created_by_user_id text);
    create table if not exists api_keys (user_id text, linked_user_id text, is_active boolean, revoked_at timestamptz);
    create table if not exists space_access (object_type text, object_id uuid, workspace_id uuid);
  `);
  await pg.exec(MIGRATION_0319);
  const db = drizzle(pg, { schema });
  return { pg, db };
}
