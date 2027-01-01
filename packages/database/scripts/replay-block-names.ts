/**
 * Does a paragraph's lasting name ever pass to another paragraph? Runs the
 * code a save runs (`nextBlockNames`) over the version histories of one space,
 * read through a pod's normal read doors. Read-only: it writes nothing, on the
 * pod or on disk, and prints counts only, never a text, a title or an id.
 *
 *   SYNAP_POD_URL=… SYNAP_HUB_API_KEY=… REPLAY_WORKSPACE_ID=… \
 *     pnpm --filter @synap/database exec tsx scripts/replay-block-names.ts
 *   Optional: REPLAY_WORDS ("plan report …", how documents are found),
 *   REPLAY_RUNS (known edits per document, 200), REPLAY_SEED.
 *
 * A history does not say which paragraph is which, so there are three checks:
 *   1. KNOWN EDITS on the real texts: removed, inserted, replaced, moved,
 *      swapped, split, joined, reworded, copied. The right answer is known:
 *      `known: WRONG` must not appear.
 *   2. A SECOND MEASURE on the real histories (groups of three letters, where
 *      the matcher counts words): a name kept through a change is `suspect`
 *      when another old paragraph is closer, or when the two are little alike.
 *   3. TWO ROUTES: from version 1 to 3 directly and through 2, no paragraph
 *      may get two different names: `routes: DIFFER` must not appear.
 * What none can settle: a paragraph deleted, or rewritten beyond half, while a
 * very similar one appears in the same save. It is counted on its own line
 * (`original gone, given to a likeness`), never hidden in the others.
 */
import {
  matchBlocks,
  splitNamedBlocks,
  type NamedBlock,
} from "../src/utils/match-block-names.js";
import {
  nextBlockNames,
  type BlockNames,
} from "../src/utils/next-block-names.js";

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const POD = need("SYNAP_POD_URL");
const KEY = need("SYNAP_HUB_API_KEY");
const SPACE = need("REPLAY_WORKSPACE_ID");
const WORDS = (
  process.env.REPLAY_WORDS ?? "plan design report review brief note work"
).split(/\s+/);
const RUNS = Number(process.env.REPLAY_RUNS ?? 200);
const SEED = Number(process.env.REPLAY_SEED ?? 1);
/** Between two requests: a check is never in a hurry. */
const PAUSE_MS = 250;
const VERSIONS_MAX = 100;
const VERSION_MAX_BYTES = 400_000;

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

/** A document's texts, oldest first; null when it has no history to replay. */
async function history(documentId: string): Promise<string[] | null> {
  const { versions } = await tool<{
    versions: Array<{ id: string; size: number }>;
  }>("synap_list_document_versions", { documentId, limit: VERSIONS_MAX });
  if (versions.length < 2 || versions.some((v) => v.size > VERSION_MAX_BYTES))
    return null;
  const texts: string[] = [];
  for (const { id } of versions.reverse()) {
    const { document } = (await request(
      `/api/hub/documents/${documentId}?at=${id}`
    )) as {
      document: { workspaceId: string; type: string; content: string };
    };
    if (document.workspaceId !== SPACE || document.type !== "markdown")
      return null;
    if (texts[texts.length - 1] !== document.content)
      texts.push(document.content);
  }
  return texts;
}

// ─── Real histories ──────────────────────────────────────────────────────────

interface Letters {
  groups: Map<string, number>;
  total: number;
}

function lettersOf(text: string): Letters {
  const plain = text.toLowerCase().replace(/\s+/g, " ");
  const groups = new Map<string, number>();
  for (let i = 0; i + 3 <= plain.length; i++) {
    const group = plain.slice(i, i + 3);
    groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  return { groups, total: Math.max(0, plain.length - 2) };
}

function inCommon(a: Letters, b: Letters): number {
  let n = 0;
  for (const [group, k] of a.groups) n += Math.min(k, b.groups.get(group) ?? 0);
  return n;
}
const alike = (a: Letters, b: Letters) =>
  (2 * inCommon(a, b)) / Math.max(1, a.total + b.total);
const held = (a: Letters, b: Letters) =>
  inCommon(a, b) / Math.max(1, Math.min(a.total, b.total));

const asOld = (blocks: NamedBlock[]) =>
  blocks.map((block) => ({ hash: block.hash, block }));

function replay(texts: string[]): void {
  let names: BlockNames = nextBlockNames(null, undefined, texts[0]!);
  for (let v = 1; v < texts.length; v++) {
    const old = splitNamedBlocks(texts[v - 1]!);
    const now = splitNamedBlocks(texts[v]!);
    const next = nextBlockNames(names, texts[v - 1]!, texts[v]!);
    count("changes replayed");
    count("names kept", next.kept);
    count("names new", next.created);
    count("names lost", next.lost);
    const oldPlace = new Map(names.blocks.map((b, i) => [b.n, i]));
    const letters = old.map((b) => lettersOf(b.text));
    now.forEach((block, j) => {
      const i = oldPlace.get(next.blocks[j]!.n);
      if (i === undefined || old[i]!.hash === block.hash) return;
      count("names kept through a change");
      // A reworded heading is kept for its neighbours, not for its words.
      if (/^h\d$/.test(block.kind)) return;
      const mine = lettersOf(block.text);
      const likeness = alike(letters[i]!, mine);
      const closer = letters.some(
        (other, k) => k !== i && alike(other, mine) >= likeness
      );
      if (closer) count("suspect: another paragraph is closer");
      else if (likeness < 0.6 && held(letters[i]!, mine) < 0.9)
        count("suspect: little alike");
    });
    names = next;
  }
  for (let v = 2; v < texts.length; v++) {
    const [a, b, c] = [texts[v - 2]!, texts[v - 1]!, texts[v]!].map(
      splitNamedBlocks
    ) as [NamedBlock[], NamedBlock[], NamedBlock[]];
    const route = (from: NamedBlock[], to: NamedBlock[]) =>
      matchBlocks(asOld(from), to).from.map((link) => link?.old);
    const first = route(a, b);
    const through = route(b, c).map((i) =>
      i === undefined ? undefined : first[i]
    );
    route(a, c).forEach((i, j) => {
      if (i === undefined) return;
      count("routes: compared");
      const place = through.indexOf(i);
      const otherName = through[j] !== undefined && through[j] !== i;
      const otherPlace = place >= 0 && place !== j;
      if (!otherName && !otherPlace) return;
      const twins =
        (otherName && a[through[j]!]!.hash === a[i]!.hash) ||
        (otherPlace && c[place]!.hash === c[j]!.hash);
      count(twins ? "routes: differ on identical twins" : "routes: DIFFER");
    });
  }
}

// ─── Known edits ─────────────────────────────────────────────────────────────

/** mulberry32: the same seed gives the same edits. */
function randomFrom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Piece {
  text: string;
  /** The old paragraphs it is. */
  from: number[];
}

const EDITS = [
  "remove",
  "insert",
  "replace",
  "move",
  "swap",
  "split",
  "join",
  "reword",
  "reword",
  "copy",
  "copy and reword",
] as const;

/** One paragraph of plain words: the only kind split, joined or reworded. */
const isPlain = (piece: Piece) =>
  !/\n|^[#>|:`$\-*+]|^\d+[.)]/.test(piece.text) &&
  piece.text.split(" ").length >= 6;

function knownEdits(source: string, strangers: string[], seed: number): void {
  const old = splitNamedBlocks(source).filter((b) => b.kind !== "section");
  if (old.length < 4 || old.length > 600) return;
  const before = old.map((b) => b.text).join("\n\n");
  if (splitNamedBlocks(before).some((b, i) => b.hash !== old[i]?.hash)) return;
  const random = randomFrom(seed);
  const pick = (n: number) => Math.floor(random() * n);
  const reword = (text: string, share: number) =>
    text
      .split(" ")
      .map((word) => (random() < share ? `w${pick(99_999)}` : word))
      .join(" ");
  const now: Piece[] = old.map((b, i) => ({ text: b.text, from: [i] }));
  for (let left = 1 + pick(6); left > 0 && now.length > 2; left--) {
    const edit = EDITS[pick(EDITS.length)]!;
    let at = pick(now.length);
    if (edit === "split" || edit === "join") {
      const fit = now.flatMap((p, k) =>
        isPlain(p) && (edit === "split" || (now[k + 1] && isPlain(now[k + 1]!)))
          ? [k]
          : []
      );
      if (fit.length === 0) continue;
      at = fit[pick(fit.length)]!;
    }
    const piece = now[at]!;
    const stranger = { text: strangers[pick(strangers.length)]!, from: [] };
    if (edit === "remove") now.splice(at, 1);
    else if (edit === "insert") now.splice(at, 0, stranger);
    else if (edit === "replace") now[at] = stranger;
    else if (edit === "move") {
      now.splice(at, 1);
      now.splice(pick(now.length + 1), 0, piece);
    } else if (edit === "swap") {
      if (at + 1 >= now.length) continue;
      now.splice(at, 2, now[at + 1]!, piece);
    } else if (edit === "split") {
      const words = piece.text.split(" ");
      const cut = 1 + pick(words.length - 1);
      now.splice(
        at,
        1,
        { text: words.slice(0, cut).join(" "), from: piece.from },
        { text: words.slice(cut).join(" "), from: piece.from }
      );
    } else if (edit === "join") {
      const second = now[at + 1]!;
      now.splice(at, 2, {
        text: `${piece.text} ${second.text}`,
        from: [...piece.from, ...second.from],
      });
    } else if (edit === "copy")
      now.splice(pick(now.length + 1), 0, { ...piece });
    else if (!isPlain(piece)) continue;
    else if (edit === "reword")
      now[at] = { ...piece, text: reword(piece.text, 0.05 + random() * 0.5) };
    else
      now.splice(pick(now.length + 1), 0, {
        text: reword(piece.text, 0.1 + random() * 0.2),
        from: [],
      });
    count("known: edits");
  }
  const after = now.map((p) => p.text).join("\n\n");
  const next = splitNamedBlocks(after);
  if (next.length !== now.length) return;
  const first = nextBlockNames(null, undefined, before);
  const oldPlace = new Map(first.blocks.map((b, i) => [b.n, i]));
  /** Is the old paragraph still there, recognisably? */
  const survives = (i: number) => {
    const was = lettersOf(old[i]!.text);
    return now.some(
      (p) => p.from.includes(i) && alike(was, lettersOf(p.text)) >= 0.5
    );
  };
  count("known: texts");
  nextBlockNames(first, before, after).blocks.forEach(({ n }, j) => {
    const i = oldPlace.get(n);
    if (i === undefined) return;
    count("known: names kept");
    const piece = now[j]!;
    if (piece.from.includes(i)) return;
    if (
      old[i]!.hash === next[j]!.hash ||
      piece.from.some((k) => old[k]!.hash === old[i]!.hash)
    )
      count("known: given to an identical twin");
    // Gone or rewritten, with a close copy or a near twin in the text: no
    // reader of the two texts could tell it from an edit.
    else if (!survives(i)) count("known: original gone, given to a likeness");
    else count("known: WRONG");
  });
}

// ─── Run ─────────────────────────────────────────────────────────────────────

const latest: string[] = [];
try {
  const ids = await documentIds();
  count("documents found", ids.size);
  for (const id of ids) {
    const texts = await history(id);
    if (!texts) {
      count("documents with no history to replay");
      continue;
    }
    count("documents replayed");
    count("versions read", texts.length);
    replay(texts);
    latest.push(texts[texts.length - 1]!);
  }
} catch (err) {
  console.error(`Stopped: ${err instanceof Error ? err.message : "unknown"}`);
  process.exitCode = 1;
}
const paragraphs = latest.map((text) =>
  splitNamedBlocks(text)
    .filter((b) => b.kind === "paragraph" && b.text.length > 60)
    .map((b) => b.text)
    .filter((t) => !t.includes("\n"))
);
latest.forEach((text, d) => {
  const strangers = paragraphs.filter((_, k) => k !== d).flat();
  if (strangers.length === 0) return;
  for (let run = 0; run < RUNS; run++)
    knownEdits(text, strangers, SEED + d * 700_001 + run * 31);
});
for (const [what, n] of [...counts].sort(([a], [b]) => a.localeCompare(b)))
  console.log(`${what}: ${n}`);
if (counts.has("known: WRONG") || counts.has("routes: DIFFER"))
  process.exitCode = 1;
