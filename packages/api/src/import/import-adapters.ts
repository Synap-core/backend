/**
 * Import source adapters.
 *
 * The ONLY place source-specific parsing lives. Each adapter turns a raw source
 * (one note, one row, one file) into the source-agnostic ImportItem. Everything
 * downstream (buildImportProposal, the endpoint, the materializer) is generic.
 *
 * Adding a new source = adding an adapter here; nothing else changes.
 */

import {
  parseMarkdown,
  parseCsv,
  parseBookmarksHtml,
  flattenChatTranscript,
} from "./import-parsers.js";
import type { ImportItem, ImportLink } from "./import-items.js";
import { dailyNoteDate } from "./import-items.js";
import { statedDates } from "./extracted-records.js";
import {
  extractIdentitySignals,
  isJunkEntityTitle,
  profileRejectsJunkTitle,
} from "@synap/database";

// ── Obsidian / wikilink-markdown adapter ───────────────────────────────────────

/**
 * Attachment/file extensions that appear in [[embeds]] but are NOT note links.
 * `[[pasted image.png]]`, `[[clip.mp4]]`, `[[doc.pdf]]` are file embeds, not
 * note-to-note references — excluding them keeps the relation graph clean and
 * stops them inflating the "unresolved links" count.
 */
const ATTACHMENT_EXT =
  /\.(png|jpe?g|gif|webp|svg|bmp|tiff?|mp4|mov|webm|avi|mkv|mp3|wav|m4a|ogg|flac|pdf|docx?|xlsx?|pptx?|zip|csv)$/i;

/**
 * Reduce a wikilink target to the NOTE NAME used for resolution.
 * Obsidian links can be bare (`Page`), path-qualified (`folder/sub/Page`), or
 * carry a heading (`Page#H`). Resolution matches on the basename (the note's
 * filename without folders), so `5. Projects/.../Hashguard` resolves to the
 * note `Hashguard`. Exported for reuse by the resolver + tests.
 */
export function wikilinkBasename(target: string): string {
  const noHeading = target.split("#")[0].trim();
  const segs = noHeading.split("/").filter(Boolean);
  return (segs.pop() ?? noHeading).trim();
}

/**
 * Extract [[wikilinks]] from markdown body.
 * Handles [[Page]], [[Page|Alias]], [[Page#Heading]], [[folder/Page]],
 * [[Page#Heading|Alias]]. De-duplicated by resolved basename. Skips attachment
 * embeds (images/pdfs/media) — those are files, not note relations.
 */
export function extractWikilinks(body: string): ImportLink[] {
  if (typeof body !== "string" || body.length === 0) return [];
  const re = /\[\[([^\]\n]+?)\]\]/g;
  const byName = new Map<string, ImportLink>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const raw = m[1].trim();
    if (!raw) continue;
    const [targetPart, alias] = raw.split("|").map((s) => s.trim());
    // Resolve to the note's basename so path-qualified links match.
    const targetName = wikilinkBasename(targetPart);
    if (!targetName) continue;
    if (ATTACHMENT_EXT.test(targetName)) continue; // file embed, not a note link
    const key = targetName.toLowerCase();
    if (!byName.has(key)) {
      byName.set(key, {
        targetName,
        ...(alias ? { alias } : {}),
      });
    }
  }
  return [...byName.values()];
}

/**
 * Extract inline #tags from body (e.g. "#project", "#area/work").
 * A tag may start with a digit ("#2nd_Brain") but holds at least one letter
 * ("#1" is not one). Ignores headings and code spans/fences. De-duplicated.
 */
export function extractInlineTags(body: string): string[] {
  if (typeof body !== "string" || body.length === 0) return [];
  const noCode = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  const tags = new Set<string>();
  const re = /(?:^|\s)#((?=[\p{M}\p{N}_/-]*\p{L})[\p{L}\p{M}\p{N}_/-]+)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(noCode)) !== null) {
    tags.add(m[1]);
  }
  return [...tags];
}

/**
 * Frontmatter `tags` (or Obsidian's singular `tag`) ∪ inline `#tags`, as one
 * de-duplicated list in first-seen order. Frontmatter may be a YAML list or a
 * comma/space-separated string; a leading `#` is stripped either way.
 */
export function noteTags(
  frontmatter: Record<string, unknown> | undefined,
  inline: string[]
): string[] {
  const raw: unknown[] = [];
  for (const key of ["tags", "tag"]) {
    const v = frontmatter?.[key];
    if (Array.isArray(v)) raw.push(...v);
    else if (typeof v === "string") raw.push(...v.split(/[,\s]+/));
  }
  raw.push(...inline);
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== "string" && typeof t !== "number") continue;
    const tag = String(t).trim().replace(/^#/, "");
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/**
 * The day a note states in its own `Date:` line, above any other text
 * (headings aside). A numeric date that reads both ways ("06/09/2023") is taken
 * day first (6 September): a default, `statedDates` alone does not decide it.
 * Undefined unless the line is one real date. Pure.
 */
function leadingNoteDate(body: string): string | undefined {
  const first = body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .find((line) => !line.startsWith("#"));
  const value = /^date\s*:(.*)$/i.exec(first ?? "")?.[1].trim();
  if (!value) return undefined;
  const stated = statedDates(value);
  if (stated.length > 1) return undefined;
  const dayFirst = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/.exec(value);
  const day =
    stated[0] ??
    (dayFirst &&
      `${dayFirst[4]}-${dayFirst[3].padStart(2, "0")}-${dayFirst[1].padStart(2, "0")}`);
  // Same calendar check as a daily note's file name: no 31 February.
  return day ? dailyNoteDate(day) : undefined;
}

/**
 * Obsidian markdown note → ImportItem.
 *
 * @param path  Vault-relative path, e.g. "Projects/2026/Launch.md"
 * @param content  Raw file content
 */
export function obsidianNoteToImportItem(
  path: string,
  content: string
): ImportItem {
  const { frontmatter, body } = parseMarkdown(content);
  const segments = path.split("/").filter(Boolean);
  const file = segments.pop() ?? path;
  const title = file.replace(/\.md$/i, "");
  const typeHint =
    typeof frontmatter?.type === "string" ? frontmatter.type : undefined;
  const inline = extractInlineTags(body);
  const tags = noteTags(frontmatter, inline);
  // A daily note (`2024-03-05.md`) is about that day, and so is a note that
  // opens with `Date: …`: the date is data, so a calendar or a timeline can
  // place it. Its own frontmatter `date` wins, then the file name.
  const day = dailyNoteDate(title) ?? leadingNoteDate(body);
  const metadata =
    day && (frontmatter?.date === undefined || frontmatter?.date === null)
      ? { ...(frontmatter ?? {}), date: day }
      : (frontmatter ?? {});
  return {
    title,
    path: segments,
    sourceFile: path,
    metadata,
    body,
    links: extractWikilinks(body),
    labels: inline,
    ...(tags.length > 0 ? { tags } : {}),
    ...(typeHint ? { typeHint } : {}),
  };
}

// ── Plain markdown adapter ─────────────────────────────────────────────────────

/**
 * Plain markdown file → ImportItem. Same as the obsidian adapter but used for
 * generic `.md` imports where wikilinks are not expected; still extracts
 * frontmatter + inline #tags. Wikilinks are extracted too (harmless when absent).
 */
export function markdownFileToImportItem(
  path: string,
  content: string
): ImportItem {
  return obsidianNoteToImportItem(path, content);
}

// ── CSV adapter ─────────────────────────────────────────────────────────────

/**
 * One CSV file → N ImportItems (one per row). Title comes from a name-ish column
 * (first matching `title`/`name`, else the first column); every other non-empty
 * cell becomes metadata. No body, links, or labels — a CSV row is flat data.
 */
export function csvFileToImportItems(content: string): ImportItem[] {
  const { headers, rows } = parseCsv(content);
  if (headers.length === 0 || rows.length === 0) return [];
  const titleHeader =
    headers.find((h) => /^(title|name)$/i.test(h)) ?? headers[0];
  return rows.map((row) => {
    const metadata: Record<string, unknown> = {};
    for (const h of headers) {
      if (h && h !== titleHeader && row[h] !== undefined && row[h] !== "") {
        metadata[h] = row[h];
      }
    }
    const title = String(row[titleHeader] ?? "Untitled").slice(0, 500);
    return {
      title,
      path: [],
      metadata,
      body: "",
      links: [],
      labels: [],
    };
  });
}

// ── CSV table-aware ingestion ─────────────────────────────────────────────────
//
// A CSV is a TABLE, not a pile of prose: every row shares ONE schema. The
// shallow row→ImportItem path above keeps each cell as raw, untyped metadata and
// has no signal to type the rows, so they all fall through to `note`. The
// table-aware path instead infers ONE profile for the whole table + a
// column→property routing plan (via the IS `analyze-bulk-mapping` capability),
// then builds TYPED ImportItems whose values are coerced to the planned types.
//
// These two helpers are the seam: `parseCsvTable` exposes the raw headers +
// sample rows the planner needs; `csvRowsToTypedImportItems` applies a resolved
// plan to every row. The orchestrator owns the IS call between them.

/** A column→property routing decision for ONE CSV header. Mirrors the IS plan's
 *  `ColumnMappingProposal` but only the fields ingestion needs. */
export interface CsvColumnPlan {
  /** Source CSV header. */
  header: string;
  /** Target property slug (already validated/normalized by the planner). */
  slug: string;
  /** Type to coerce the cell value to before storing. */
  valueType: "string" | "number" | "date" | "boolean";
  /** "skip" columns are dropped; everything else lands on the row entity. */
  scope: "primary" | "companion" | "context" | "skip";
  /**
   * Where the value lands, set by `refineCsvTablePlan`. Absent or "entity" ⇒ a
   * property of the row entity (today's behaviour); "facet" ⇒ a property of the
   * row's role facet (`CsvTablePlan.rowFacet`); "title" ⇒ consumed by the
   * composed title (`titleColumns`); "organization" ⇒ consumed by the
   * organisation link (`CsvTablePlan.organization`).
   */
  routedTo?: "entity" | "facet" | "title" | "organization";
}

/** Resolved table-ingestion plan: ONE profile for all rows + per-column routing
 *  + which header supplies the title. */
export interface CsvTablePlan {
  /** Profile slug applied to EVERY row entity (already gated against validSlugs). */
  profileSlug: string;
  /** Header whose cell becomes the entity title (null → synthetic "Untitled"). */
  titleColumn: string | null;
  /** Per-column routing. Headers absent here are dropped. */
  columns: CsvColumnPlan[];
  /**
   * When set, the title is these columns' non-empty values joined by a space
   * ("First Name" + "Last Name"). Takes precedence over `titleColumn`.
   */
  titleColumns?: string[];
  /** Role facet every row entity wears (the planner picked a role). */
  rowFacet?: { profileSlug: string };
  /**
   * A column naming the row's organisation: each distinct value becomes ONE
   * entity of `profileSlug` (see `addLinkTargetItems`), linked from the row by
   * `relationType`.
   */
  organization?: { header: string; profileSlug: string; relationType: string };
}

/** Parse a CSV into the raw shape the bulk-mapping planner consumes:
 *  the header list + the first `sampleLimit` rows as ordered string arrays. */
export function parseCsvTable(
  content: string,
  sampleLimit = 20
): {
  headers: string[];
  sampleRows: string[][];
  rows: Record<string, string>[];
  /** Lines skipped before the header row (see `parseCsv`). */
  preambleLines: string[];
} {
  const { headers, rows, preambleLines } = parseCsv(content);
  const sampleRows = rows
    .slice(0, sampleLimit)
    .map((row) => headers.map((h) => String(row[h] ?? "")));
  return { headers, sampleRows, rows, preambleLines };
}

/** Coerce a raw CSV cell string to the planned value type. Unparseable values
 *  fall back to the trimmed string (faithful — never drop data on a bad guess). */
function coerceCellValue(
  raw: string,
  valueType: CsvColumnPlan["valueType"]
): unknown {
  const v = raw.trim();
  if (v === "") return undefined;
  switch (valueType) {
    case "number": {
      const n = Number(v.replace(/[, ]/g, ""));
      return Number.isFinite(n) ? n : v;
    }
    case "boolean": {
      if (/^(true|yes|y|1)$/i.test(v)) return true;
      if (/^(false|no|n|0)$/i.test(v)) return false;
      return v;
    }
    case "date": {
      const t = Date.parse(v);
      return Number.isNaN(t) ? v : new Date(t).toISOString();
    }
    default:
      return v;
  }
}

/**
 * Apply a resolved `CsvTablePlan` to every parsed CSV row, producing TYPED
 * ImportItems: each row → one item typed as `plan.profileSlug` (via `typeHint`),
 * with mapped, type-coerced properties keyed by their planned slug. The enrich
 * body is a readable "Header: value" block (real signal for any AI step), built
 * the same way `connectorRecordToImportItem` does.
 *
 * EMPTY-ROW HYGIENE: a row whose title resolves to "Untitled" with zero mapped
 * fields (blank/separator lines) is dropped so it never becomes an empty note.
 */
export function csvRowsToTypedImportItems(
  rows: Record<string, string>[],
  plan: CsvTablePlan
): ImportItem[] {
  const kept = plan.columns.filter((c) => c.scope !== "skip");
  const items: ImportItem[] = [];
  for (const row of rows) {
    const metadata: Record<string, unknown> = {};
    const facetProperties: Record<string, unknown> = {};
    const bodyLines: string[] = [];
    for (const col of kept) {
      const raw = row[col.header];
      if (raw === undefined) continue;
      const value = coerceCellValue(String(raw), col.valueType);
      if (value === undefined) continue;
      bodyLines.push(`${col.header}: ${String(raw).trim()}`);
      // Consumed by the title / the organisation link: the value lives there,
      // not as a second copy in a property.
      if (col.routedTo === "title" || col.routedTo === "organization") continue;
      if (col.routedTo === "facet") facetProperties[col.slug] = value;
      else metadata[col.slug] = value;
    }

    const rawTitle = plan.titleColumns
      ? plan.titleColumns
          .map((h) => String(row[h] ?? "").trim())
          .filter(Boolean)
          .join(" ")
      : plan.titleColumn
        ? row[plan.titleColumn]
        : undefined;
    // A placeholder name ("-", "…", "Unknown", "Freelance") names nobody:
    // read it as NO title — the same predicate the create door refuses with —
    // so the row follows the nameless-row rules below (skipped when nothing
    // identifies it, else kept as "Untitled") instead of failing the approval.
    const trimmedTitle = String(rawTitle ?? "")
      .trim()
      .slice(0, 500);
    const title = isJunkEntityTitle(trimmedTitle) ? "Untitled" : trimmedTitle;

    // A placeholder employer ("Freelance", "Indépendant", "Stealth", "-",
    // "…") names no organisation: no company, no link. Judged by the SAME
    // predicate the create door refuses with (`isJunkEntityTitle`), so analyze
    // never proposes a company the approval will refuse — one such op refused
    // the whole 2,827-entity proposal 0728053b (2026-10-22). The cell's text is
    // already in `bodyLines` above.
    const organizationCell = plan.organization
      ? String(row[plan.organization.header] ?? "").trim()
      : "";
    const organizationName = isJunkEntityTitle(organizationCell)
      ? ""
      : organizationCell;

    // A NAMELESS row of a kind that must be named (person, company, contact)
    // or of a composed-name table is kept only when it carries a STRONG
    // identity signal — email, phone, profile URL, handle: the atoms
    // `extractIdentitySignals` registers, the same ones the create door merges
    // on. Any other value (a "Connected On" date, a position) identifies nobody:
    // an export lists members who hid their profile as a bare date, and 114 of
    // them became same-name "Untitled" people the apply-time weak-dedup gate
    // would refuse (live dry run, 2026-10-22). Skipped; the caller counts it.
    if (
      title === "Untitled" &&
      (plan.titleColumns || profileRejectsJunkTitle(plan.profileSlug)) &&
      extractIdentitySignals(metadata, { kind: plan.profileSlug }).length === 0
    ) {
      continue;
    }

    // Drop blank/separator rows: no title signal AND no mapped data.
    if (
      title === "Untitled" &&
      Object.keys(metadata).length === 0 &&
      Object.keys(facetProperties).length === 0 &&
      !organizationName
    ) {
      continue;
    }

    items.push({
      title,
      path: [],
      metadata,
      body: bodyLines.join("\n"),
      links:
        plan.organization && organizationName
          ? [
              {
                targetName: organizationName,
                targetType: plan.organization.profileSlug,
                relationType: plan.organization.relationType,
                createIfMissing: true,
              },
            ]
          : [],
      labels: [],
      typeHint: plan.profileSlug,
      ...(plan.rowFacet
        ? {
            facets: [
              {
                profileSlug: plan.rowFacet.profileSlug,
                ...(Object.keys(facetProperties).length > 0
                  ? { properties: facetProperties }
                  : {}),
              },
            ],
          }
        : {}),
    });
  }
  return items;
}

// ── Bookmark (Netscape HTML) adapter ──────────────────────────────────────────

/**
 * One bookmarks HTML file → N ImportItems (one per link). Each becomes a
 * `bookmark`-typed item with the url in metadata and any export tags as labels.
 */
export function bookmarksFileToImportItems(content: string): ImportItem[] {
  return parseBookmarksHtml(content).map((b) => ({
    title: b.title.slice(0, 500),
    path: [],
    metadata: { url: b.url },
    body: "",
    links: [],
    labels: b.tags
      ? b.tags
          .split(/[,;]/)
          .map((t) => t.trim())
          .filter(Boolean)
      : [],
    typeHint: "bookmark",
  }));
}

// ── JSON chat adapter ─────────────────────────────────────────────────────────

/**
 * One JSON file → ONE ImportItem whose body is a readable chat transcript.
 *
 * PRODUCT DECISION: a JSON chat-export is NOT imported as channels + messages —
 * it is flattened to a "Speaker: text" transcript and routed through the SAME
 * deep/prose structuring the markdown path uses, so the conversation yields an
 * ENTITY GRAPH (entities + relations extracted from the content).
 *
 * If the JSON is chat-shaped → transcript body. Otherwise → fall back to the raw
 * JSON text as the body so it is still structurable as prose. Either way the
 * orchestrator's prose/deep path turns it into an entity-graph proposal.
 */
export function jsonFileToImportItem(
  path: string,
  content: string
): ImportItem {
  const segments = path.split("/").filter(Boolean);
  const file = segments.pop() ?? path;
  const fileTitle = file.replace(/\.json$/i, "");

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Not valid JSON — treat the raw text as the body for structuring.
    return {
      title: fileTitle || "Imported JSON",
      path: segments,
      sourceFile: path,
      metadata: {},
      body: content,
      links: [],
      labels: [],
    };
  }

  const flat = flattenChatTranscript(parsed);
  if (flat) {
    return {
      title: flat.title || fileTitle || "Imported chat",
      path: segments,
      sourceFile: path,
      metadata: {},
      body: flat.transcript,
      links: [],
      labels: [],
    };
  }

  // Not chat-shaped → fall back to the raw JSON text as structurable content.
  return {
    title: fileTitle || "Imported JSON",
    path: segments,
    sourceFile: path,
    metadata: {},
    body: content,
    links: [],
    labels: [],
  };
}

// ── Connector-sync adapter ────────────────────────────────────────────────────

/**
 * One connector record → ONE ImportItem (1 record → 1 entity-candidate).
 *
 * A synced connector record is flat structured data, so it maps DIRECTLY: the
 * record's natural title (first name-ish field, else the synthetic path) becomes
 * the title, every primitive field becomes metadata, and a readable "key: value"
 * text block becomes the body (so the structuring model has prose to read). This
 * replaces the old CSV-aggregation stopgap (N records → one CSV blob → re-parse).
 */
export function connectorRecordToImportItem(
  path: string,
  record: Record<string, unknown>
): ImportItem {
  const entries = Object.entries(record).filter(
    ([, v]) => v !== null && v !== undefined && v !== ""
  );

  // Natural title: first name-ish field, else the synthetic path's basename.
  const titleKey = Object.keys(record).find((k) =>
    /^(title|name|subject|label|full_?name)$/i.test(k)
  );
  const rawTitle = titleKey ? record[titleKey] : undefined;
  const fallback = path.split("/").pop() ?? path;
  const title = (
    typeof rawTitle === "string" || typeof rawTitle === "number"
      ? String(rawTitle)
      : fallback
  ).slice(0, 500);

  const metadata: Record<string, unknown> = {};
  const bodyLines: string[] = [];
  for (const [k, v] of entries) {
    metadata[k] = v;
    const display =
      typeof v === "string" || typeof v === "number" || typeof v === "boolean"
        ? String(v)
        : JSON.stringify(v);
    bodyLines.push(`${k}: ${display}`);
  }

  return {
    title: title || "Untitled record",
    path: [],
    metadata,
    body: bodyLines.join("\n"),
    links: [],
    labels: [],
  };
}

// ── Adapter registry ───────────────────────────────────────────────────────────

export type ImportSource =
  "obsidian" | "markdown" | "csv" | "bookmark" | "json" | "connector_sync";

/**
 * Resolve a batch of raw `{ path, content }` records to ImportItems for a given
 * source. New sources (apple-notes, notion, folder) plug in here.
 *
 * Note: file-shaped sources (csv, bookmark) expand a SINGLE file into many items
 * (one per row/link), so this flat-maps rather than mapping 1:1.
 */
export function adaptItems(
  source: ImportSource,
  raw: Array<{ path: string; content: string }>
): ImportItem[] {
  switch (source) {
    case "obsidian":
      return raw.map((r) => obsidianNoteToImportItem(r.path, r.content));
    case "markdown":
      return raw.map((r) => markdownFileToImportItem(r.path, r.content));
    case "csv":
      return raw.flatMap((r) => csvFileToImportItems(r.content));
    case "bookmark":
      return raw.flatMap((r) => bookmarksFileToImportItems(r.content));
    case "json":
      return raw.map((r) => jsonFileToImportItem(r.path, r.content));
    case "connector_sync":
      // Each raw item's `content` is ONE record serialized as JSON (1:1, set by
      // the connector→import bridge). Parse it back to the record object.
      return raw.map((r) => {
        let record: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(r.content);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            record = parsed as Record<string, unknown>;
          }
        } catch {
          // Non-JSON content — keep the raw text as a single field.
          record = { value: r.content };
        }
        return connectorRecordToImportItem(r.path, record);
      });
    default:
      // Exhaustive: TS errors here if a new ImportSource is added without a case.
      return ((_: never) => [])(source);
  }
}
