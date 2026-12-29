/**
 * THE PICTURE A NEEDS-YOU ROW LEADS WITH (plan 25a50ba4 L2, decision
 * 79eb0b7b D1): an ask's hand-back `show[0]`, the object the agent wants the
 * person to look at, drawn as a thumbnail on the row.
 *
 * The ref is already floored and named for the READER by the owed read
 * (`stampOwedSlots` → `resolveLookedAtForReader`: a ref the reader cannot see
 * is dropped before it reaches the row), so this read only adds the preview's
 * two facts (the stored media type and the document holding the bytes), the
 * same projection a session's outputs read (`SessionOutput.media`,
 * `session-outputs.ts`): never the whole JSONB. Read ONCE per page, for the
 * rows' heroes only, as two bounded `IN (...)` reads (`rules/read-performance`).
 * A failed read THROWS, like any other half of the needs-you read.
 */
import {
  and,
  db,
  documents,
  drizzleSql,
  entities,
  inArray,
  isNull,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import type { Signal, SignalHero } from "./needs-you-union.js";

/** The kinds a picture can come from: a file entity, or a document. */
type HeroKind = SignalHero["kind"];
const HERO_KINDS: ReadonlySet<string> = new Set<HeroKind>([
  "entity",
  "document",
]);

/** A row's hero ref: its ask's first `show` ref, when it can be a picture. */
export function heroRefOf(
  s: Signal
): { kind: HeroKind; id: string; title?: string } | null {
  const show = (s.ask as { show?: unknown } | undefined)?.show;
  if (!Array.isArray(show) || show.length === 0) return null;
  const first = show[0] as { kind?: unknown; id?: unknown; title?: unknown };
  if (typeof first?.kind !== "string" || !HERO_KINDS.has(first.kind))
    return null;
  if (typeof first.id !== "string" || !isUuid(first.id)) return null;
  return {
    kind: first.kind as HeroKind,
    id: first.id,
    ...(typeof first.title === "string" && first.title
      ? { title: first.title }
      : {}),
  };
}

/** `kind:id` → the preview facts, for these refs. */
export async function readHeroMedia(
  refs: ReadonlyArray<{ kind: HeroKind; id: string }>,
  database: typeof db = db
): Promise<Map<string, SignalHero["media"]>> {
  const ids = (kind: HeroKind) => [
    ...new Set(refs.filter((r) => r.kind === kind).map((r) => r.id)),
  ];
  const entityIds = ids("entity");
  const documentIds = ids("document");
  const [entityRows, documentRows] = await Promise.all([
    entityIds.length
      ? database
          .select({
            id: entities.id,
            documentId: entities.documentId,
            mimeType: drizzleSql<
              string | null
            >`${entities.properties} ->> 'mimeType'`,
          })
          .from(entities)
          .where(inArray(entities.id, entityIds))
      : Promise.resolve([]),
    documentIds.length
      ? database
          .select({
            id: documents.id,
            type: documents.type,
            mimeType: documents.mimeType,
          })
          .from(documents)
          .where(
            and(inArray(documents.id, documentIds), isNull(documents.deletedAt))
          )
      : Promise.resolve([]),
  ]);
  const out = new Map<string, SignalHero["media"]>();
  for (const r of entityRows) {
    if (!r.documentId && !r.mimeType) continue;
    out.set(`entity:${r.id}`, {
      mimeType: r.mimeType?.trim() || null,
      documentId: r.documentId ?? null,
    });
  }
  for (const r of documentRows) {
    out.set(`document:${r.id}`, {
      mimeType: r.mimeType?.trim() || null,
      documentId: r.id,
      documentType: r.type,
    });
  }
  return out;
}

/** Each row with its hero, when its ask shows a picture the pod holds. Pure. */
export function stampHeroes(
  signals: readonly Signal[],
  media: ReadonlyMap<string, SignalHero["media"]>
): Signal[] {
  return signals.map((s) => {
    const ref = heroRefOf(s);
    const facts = ref ? media.get(`${ref.kind}:${ref.id}`) : undefined;
    return ref && facts ? { ...s, hero: { ...ref, media: facts } } : s;
  });
}
