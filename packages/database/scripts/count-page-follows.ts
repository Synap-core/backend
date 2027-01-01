/**
 * How many of a real document's paragraphs can a made page tie to one by one?
 * Draws the real texts of one space as a page and as slides, in every
 * template, ties each text of the page to the paragraphs it shows
 * (`tieParagraphs`, the very code a make runs) and counts. Read-only: it
 * writes nothing, on the pod or on disk, and prints counts only, never a
 * text, a title or an id. The texts are read through the pod's normal read
 * doors and stay in memory.
 *
 *   SYNAP_POD_URL=… SYNAP_HUB_API_KEY=… \
 *     pnpm --filter @synap/database exec tsx scripts/count-page-follows.ts
 *   Optional: COUNT_WORDS ("plan report …", how documents are found),
 *   COUNT_DOCUMENTS (most texts read, 300).
 *
 * It answers the doubt of a page that remembers what it shows: lists with
 * blank lines between their items and raw html are the paragraphs a page
 * might not tie one by one.
 *   - tied one by one: a paragraph that is exactly the lines of a text;
 *   - grouped: a paragraph that reads right only with its neighbours, tied
 *     with them as one group;
 *   - not tied: no text shows exactly its lines (shows nothing is apart).
 * A document whose page cannot be read as slides or as a page is counted on
 * its own line.
 */
import { splitNamedBlocks } from "../src/utils/match-block-names.js";
import { readableMarkdown } from "../../markdown-core/src/readable.js";
import {
  PAGE_TEMPLATES,
  defaultRecipe,
  drawParagraph,
  renderPage,
  tieParagraphs,
  type PageRecipe,
  type PageText,
  type PageType,
} from "../../markdown-core/src/made-page/index.js";
import {
  blocksOf,
  pageFromMade,
} from "../../markdown-core/src/page-layout/index.js";
import { deckFromMade } from "../../markdown-core/src/slides/index.js";

/** The one space this reads: the Builder's. Nothing else is asked for. */
const SPACE = "808939d1-86b3-4c52-a153-ae06ece2c54e";
const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const POD = need("SYNAP_POD_URL");
const KEY = need("SYNAP_HUB_API_KEY");
const WORDS = (
  process.env.COUNT_WORDS ?? "plan design report review brief note work"
).split(/\s+/);
const MAX_DOCUMENTS = Number(process.env.COUNT_DOCUMENTS ?? 300);
/** Between two requests: a count is never in a hurry. */
const PAUSE_MS = 250;
const TEXT_MAX_CHARS = 400_000;

const counts = new Map<string, number>();
const count = (what: string, n = 1) =>
  counts.set(what, (counts.get(what) ?? 0) + n);

// ─── Reading ─────────────────────────────────────────────────────────────────

/** A refused read ends the run: the key may not read this, so nothing may. */
class Refused extends Error {}

async function request(path: string, body?: object): Promise<unknown> {
  await new Promise((done) => setTimeout(done, PAUSE_MS));
  const answer = await fetch(new URL(path, POD), {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  if (answer.status === 401 || answer.status === 403)
    throw new Refused(`a read was refused (${answer.status})`);
  if (!answer.ok) throw new Error(`a read failed (${answer.status})`);
  const text = await answer.text();
  const event = text.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(event ? event.slice(5) : text);
}

async function tool<T>(name: string, args: object): Promise<T> {
  const answer = (await request("/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  })) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  const text = answer.result?.content?.[0]?.text;
  if (!text || answer.result?.isError) throw new Error(`${name} failed`);
  return JSON.parse(text) as T;
}

async function documentIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const word of WORDS) {
    const found = await tool<{
      documents?: {
        matches: Array<{ kind: string; id: string; workspaceId?: string }>;
      };
    }>("synap_find", {
      intent: word,
      catalogs: ["documents"],
      workspaceId: SPACE,
      limit: 50,
    });
    for (const m of found.documents?.matches ?? [])
      if (m.kind === "document" && m.workspaceId === SPACE) ids.add(m.id);
  }
  return ids;
}

/** A markdown document's title and text; null for any other. */
async function read(
  documentId: string
): Promise<{ title: string; text: string } | null> {
  const { document } = (await request(`/api/hub/documents/${documentId}`)) as {
    document: {
      workspaceId: string;
      type: string;
      title: string;
      content: string;
    };
  };
  if (
    document.workspaceId !== SPACE ||
    document.type !== "markdown" ||
    document.content.length > TEXT_MAX_CHARS
  )
    return null;
  return { title: document.title, text: document.content };
}

// ─── Counting ────────────────────────────────────────────────────────────────

const label = () => "embed";

function textsOf(
  type: PageType,
  html: string,
  title: string,
  recipe: PageRecipe
): PageText[] | null {
  const made = { html, title, recipe, lang: "en" as const };
  if (type === "slides") {
    const deck = deckFromMade(made);
    return (
      deck &&
      deck.slides.flatMap((s) =>
        s.objects.flatMap((o): PageText[] =>
          o.kind === "text"
            ? [{ at: `${s.id}/${o.id}`, source: o.source, lines: o.lines }]
            : o.kind === "table"
              ? [{ at: `${s.id}/${o.id}`, source: o.source, table: o }]
              : []
        )
      )
    );
  }
  const layout = pageFromMade(made);
  return (
    layout &&
    blocksOf(layout).flatMap((b): PageText[] =>
      b.kind === "text" || b.kind === "quote"
        ? [{ at: b.id, source: b.source, lines: b.lines }]
        : b.kind === "table"
          ? [{ at: b.id, source: b.source, table: b }]
          : []
    )
  );
}

function tally(title: string, text: string): void {
  const paragraphs = splitNamedBlocks(text).map((b) =>
    readableMarkdown(b.text, label)
  );
  const markdown = readableMarkdown(text, label);
  for (const type of ["page", "slides"] as const)
    for (const template of PAGE_TEMPLATES[type]) {
      const recipe: PageRecipe = { ...defaultRecipe(type), template };
      const where = `${type}/${template}`;
      const html = renderPage({ title, markdown, recipe });
      const texts = textsOf(type, html, title, recipe);
      if (!texts) {
        count(`${where}: documents whose page is not read as a structure`);
        continue;
      }
      count(`${where}: documents`);
      const tied = tieParagraphs({
        blocks: paragraphs,
        draw: { title, recipe },
        texts,
      });
      const sourced = texts.filter((t) => t.source).length;
      count(`${where}: texts of the document`, sourced);
      count(`${where}: texts tied`, tied.length);
      const units = new Map(
        tied.flatMap((t) => t.units.map((u) => [u.block, u] as const))
      );
      paragraphs.forEach((markdownOf, i) => {
        count(`${where}: paragraphs`);
        const unit = units.get(i);
        if (unit) {
          const grouped = unit.joined || units.get(i + 1)?.joined === true;
          count(
            `${where}: paragraphs ${grouped ? "grouped" : "tied one by one"}`
          );
          return;
        }
        const drawn = drawParagraph(markdownOf, { title, recipe });
        const shows =
          drawn !== null &&
          !("note" in drawn) &&
          ("heading" in drawn || drawn.atoms.some((a) => !("rule" in a)));
        count(
          `${where}: paragraphs ${shows ? "not tied" : "not tied, show nothing"}`
        );
      });
    }
}

// ─── Run ─────────────────────────────────────────────────────────────────────

try {
  const ids = [...(await documentIds())].slice(0, MAX_DOCUMENTS);
  count("documents found", ids.length);
  for (const id of ids) {
    const doc = await read(id);
    if (!doc) {
      count("documents not markdown, or too long");
      continue;
    }
    count("documents read");
    tally(doc.title, doc.text);
  }
} catch (err) {
  console.error(`Stopped: ${err instanceof Error ? err.message : "unknown"}`);
  process.exitCode = 1;
}
for (const [what, n] of [...counts].sort(([a], [b]) => a.localeCompare(b)))
  console.log(`${what}: ${n}`);
