/**
 * RECORDS PUBLISHED INTO A SITE ARE THE RECORDS THAT WERE REVIEWED.
 *
 * A request to publish records into a site (`share/create`,
 * `op: "publish_records"`) keeps, for each record, the exact version and one
 * value for the rest of what goes public of it: its space, its document, its
 * place on the site, its name and its public fields with their values. Approval
 * publishes that version, and skips and names a record whose value moved
 * (`applySitePublish`): the others still go.
 *
 * The request holds field NAMES and that one value, never a field's value nor a
 * record's name: it is read in the site's space, and a record may be of another.
 */

import { createHash } from "node:crypto";
import { and, eq, inArray, type getDb } from "@synap/database";
import { documentVersions, entities } from "@synap/database/schema";
import { stableStringify } from "../../utils/stable-stringify.js";
import { publishPinId } from "./publish-service.js";
import type { SiteMemberPlan } from "./site-service.js";

type Db = Awaited<ReturnType<typeof getDb>>;

/** One record as a request asked for it. */
export interface HeldRecord {
  entityId: string;
  /** Null: it had no text to pin. */
  versionId: string | null;
  versionNumber: number | null;
  versionReleased: boolean;
  publicFields: string[];
  fingerprint: string;
}

export const RECORD_CHANGED =
  "it changed since it was asked to be published (its name, its space, its address on the site, its public fields or its text). Ask to publish it again as it is now.";

async function titlesOf(
  database: Db,
  members: readonly SiteMemberPlan[]
): Promise<Map<string, string | null>> {
  if (members.length === 0) return new Map();
  const rows = await database
    .select({ id: entities.id, title: entities.title })
    .from(entities)
    .where(
      inArray(
        entities.id,
        members.map((m) => m.entityId)
      )
    );
  return new Map(rows.map((r) => [r.id, r.title]));
}

/** Over the very snapshot that is stored: what is compared is what is published. */
function fingerprintOf(m: SiteMemberPlan, title: string | null): string {
  return createHash("sha256")
    .update(
      stableStringify({
        record: m.entityId,
        space: m.workspaceId,
        document: m.documentId,
        collection: m.collection,
        slug: m.slug,
        title,
        snapshot: m.snapshot,
      })
    )
    .digest("hex");
}

/** A version of this record's document, or undefined. */
async function versionOf(
  database: Db,
  m: SiteMemberPlan,
  versionId: string | null
): Promise<{ number: number; kind: string | null } | undefined> {
  if (!versionId || !m.documentId) return undefined;
  const [version] = await database
    .select({ number: documentVersions.version, kind: documentVersions.kind })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.documentId, m.documentId)
      )
    )
    .limit(1);
  return version;
}

/** What a request says of each record it asks to publish. */
export async function recordsAsAsked(
  database: Db,
  members: readonly SiteMemberPlan[]
): Promise<HeldRecord[]> {
  const titles = await titlesOf(database, members);
  const held: HeldRecord[] = [];
  for (const m of members) {
    const versionId = await publishPinId(database, m.documentId);
    const version = await versionOf(database, m, versionId);
    held.push({
      entityId: m.entityId,
      versionId,
      versionNumber: version?.number ?? null,
      versionReleased: version?.kind === "release",
      publicFields: Object.keys(m.snapshot).sort(),
      fingerprint: fingerprintOf(m, titles.get(m.entityId) ?? null),
    });
  }
  return held;
}

/** The records, of these, that still are what the request asked for. */
export async function recordsStillAsAsked(
  database: Db,
  members: readonly SiteMemberPlan[],
  held: ReadonlyMap<string, HeldRecord>
): Promise<Set<string>> {
  const titles = await titlesOf(database, members);
  const same = new Set<string>();
  for (const m of members) {
    const asked = held.get(m.entityId);
    if (!asked) continue;
    const title = titles.get(m.entityId) ?? null;
    if (fingerprintOf(m, title) !== asked.fingerprint) continue;
    if (asked.versionId && !(await versionOf(database, m, asked.versionId))) {
      continue;
    }
    same.add(m.entityId);
  }
  return same;
}

/** The stored records, when they say it of every one of `entityIds`; else null. */
export function readHeldRecords(
  raw: unknown,
  entityIds: readonly string[]
): Map<string, HeldRecord> | null {
  if (!Array.isArray(raw)) return null;
  const held = new Map<string, HeldRecord>();
  for (const r of raw as Array<Partial<HeldRecord> | null>) {
    if (
      !r ||
      typeof r.entityId !== "string" ||
      typeof r.fingerprint !== "string" ||
      (r.versionId !== null && typeof r.versionId !== "string")
    ) {
      return null;
    }
    held.set(r.entityId, r as HeldRecord);
  }
  return entityIds.every((id) => held.has(id)) ? held : null;
}
