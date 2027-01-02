import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * TRIPWIRE: a LIST of views leaves out what an extension that is switched off
 * hides, through ONE condition (`viewsShownWhere`,
 * `services/extensions/hidden.ts`). Everything else that reads views must
 * still find a hidden one: opening by id, an embed, a permission check, the
 * reconcile, an export, the switch itself.
 *
 * Which is which cannot be read from the code, so every file that reads MANY
 * views is classified here, with its exact number of such reads, how many of
 * them are lists, and why the rest are not. A new read moves the number and
 * the build stops until someone says which it is.
 *
 * The read sites are found, never listed by hand: `.from(views)` (through any
 * alias import of the table used today), `query.views.findMany`, and the
 * scoped `findMany<…>(views, …)`. A `findFirst` reads one row a caller already
 * named, so it is not a list and is not counted.
 *
 * Cannot see (by reading the scan): raw SQL that names the table (none in
 * `api/src` today), a table passed as a variable (`readableIds`, the object
 * graph's and `/resolve`'s probes: all by id), the search index itself (its
 * hits pass `withoutUnlistableEntityHits`, classified below), and WHICH read
 * of a file calls the helper. The behaviour of each list is in
 * `services/extensions/switch.pglite.test.ts`.
 */

const PACKAGES = join(__dirname, "../../..");
const SCANNED = [
  "packages/api/src",
  "packages/database/src",
  "packages/jobs/src",
  "packages/search/src",
  "apps/api/src",
];
const ROOT = join(PACKAGES, "..");

interface Reader {
  reads: number;
  /** How many of them are lists, each through the helper. */
  lists?: number;
  why: string;
}

const READERS: Record<string, Reader> = {
  // ── Lists a person or an agent browses ───────────────────────────────────
  "packages/api/src/routers/views.ts": {
    reads: 4,
    lists: 1,
    why: "views.list; the others find a view by its identity on create and the Home (two)",
  },
  "packages/api/src/services/whiteboards/scoped-board.ts": {
    reads: 1,
    why: "the canonical board of a place, by the place's own predicate (a hidden board is still the place's one board: making a twin would hit the unique index)",
  },
  "packages/api/src/routers/views-admin-list.ts": {
    reads: 3,
    lists: 1,
    why: "pod admin's list: the page, its total and its layout counts share one condition",
  },
  "packages/api/src/routers/hub-protocol/views.ts": {
    reads: 1,
    lists: 1,
    why: "Hub REST GET /views and MCP synap_list_views",
  },
  "packages/api/src/routers/channels/mentionables.ts": {
    reads: 1,
    lists: 1,
    why: "what an @ or # picker offers",
  },
  "packages/api/src/services/capabilities/find-objects.ts": {
    reads: 1,
    lists: 1,
    why: "synap_find and the palette's catalog search",
  },
  "packages/api/src/services/surfaces/for-object.ts": {
    reads: 2,
    lists: 1,
    why: "the views anchored to a thing; the other names surfaces by id",
  },
  "packages/api/src/services/surfaces/frame-launcher-reads.ts": {
    reads: 1,
    lists: 1,
    why: "the command bar's Recent: the views the person opened",
  },
  // ── The helper and the switch ────────────────────────────────────────────
  "packages/api/src/services/extensions/hidden.ts": {
    reads: 2,
    why: "counts and names the hidden ones",
  },
  "packages/api/src/services/extensions/contents.ts": {
    reads: 1,
    why: "what an extension brought, hidden or not",
  },
  "packages/api/src/services/extensions/label-unlabelled.ts": {
    reads: 2,
    why: "whether an unlabelled one was made near an install, and the rows to label by id, hidden or not",
  },
  "packages/api/src/services/extensions/switch.ts": {
    reads: 3,
    why: "the Home, the recorded views, and which ids still exist",
  },
  // ── By id: a direct link, an embed, a reference, a permission check ──────
  "packages/api/src/routers/resource-state.ts": {
    reads: 1,
    why: "permission check of named ids",
  },
  "packages/api/src/routers/subscriptions.ts": {
    reads: 1,
    why: "names of subscribed ids",
  },
  "packages/api/src/routers/proposals/object-refs.ts": {
    reads: 1,
    why: "names of ids a proposal refers to",
  },
  "packages/api/src/utils/object-room-floors.ts": {
    reads: 2,
    why: "permission checks, by document id and by view id",
  },
  "packages/database/src/repositories/channel-repository.ts": {
    reads: 1,
    why: "the owner of the view a conversation is about, by id",
  },
  "packages/api/src/utils/document-edit-access.ts": {
    reads: 1,
    why: "the view that owns a document, for its title and its access",
  },
  "packages/api/src/services/document-delete/delete-document.ts": {
    reads: 1,
    why: "the view whose canvas a document is, by document id: a refusal to delete it, hidden or not",
  },
  "packages/api/src/utils/composite-update-caller.ts": {
    reads: 1,
    why: "the row a write names",
  },
  "packages/api/src/utils/rule-loop-callers.ts": {
    reads: 1,
    why: "the row a write names",
  },
  "packages/api/src/services/move-to-space.ts": {
    reads: 1,
    why: "the row a move names",
  },
  "packages/api/src/services/focus-sessions/session-record-line.ts": {
    reads: 1,
    why: "the name of a view a session just created, by id",
  },
  "packages/api/src/services/view-trust-service.ts": {
    reads: 1,
    why: "one view's trust, by id",
  },
  "packages/api/src/utils/grant-write-check.ts": {
    reads: 1,
    why: "the space a view an update names already lives in, by id (a permission check: a hidden view is still checked where it lives)",
  },
  "packages/api/src/services/cells/place-cell-on-view.ts": {
    reads: 4,
    why: "the view a cell is placed on",
  },
  "packages/api/src/services/reversibility/safe-revert.ts": {
    reads: 2,
    why: "the rows an undo restores",
  },
  "packages/api/src/services/preferences/rail-pins.ts": {
    reads: 2,
    why: "the views a person's pins and the space's sidebar already name",
  },
  "packages/api/src/services/sharing/share-service.ts": {
    reads: 5,
    why: "one shared view by id (four), and what a project EXPOSES, which its owner must be able to see and stop",
  },
  "packages/api/src/services/focus-sessions/session-outputs.ts": {
    reads: 1,
    why: "names of a session's outputs",
  },
  "packages/api/src/services/imports/build.ts": {
    reads: 1,
    why: "does the view an import made still exist",
  },
  "packages/api/src/services/diagnose/resolve-object-kind.ts": {
    reads: 1,
    why: "resolving an id",
  },
  "packages/api/src/services/diagnose/index.ts": {
    reads: 1,
    why: "explaining one id",
  },
  "packages/api/src/services/whiteboards/place-on-board.ts": {
    reads: 1,
    why: "the views a board embeds",
  },
  "packages/api/src/services/surfaces/key-binding.ts": {
    reads: 1,
    why: "the view a cell key is bound to",
  },
  "packages/api/src/services/surfaces/attach.ts": {
    reads: 2,
    why: "the surfaces a thing already carries, by id",
  },
  "packages/api/src/services/surfaces/pod-attached.ts": {
    reads: 1,
    why: "names of attached surfaces, by id",
  },
  "packages/api/src/services/capture-agent/fenced-capture-graph.ts": {
    reads: 1,
    why: "permission check of named ids",
  },
  "packages/api/src/services/entity-body/document-ownership.ts": {
    reads: 1,
    why: "the view that owns a document",
  },
  "packages/api/src/services/workspace-primary-surface-check.ts": {
    reads: 1,
    why: "does the chosen start page exist",
  },
  "apps/api/src/index.ts": {
    reads: 1,
    why: "/open/<id>: which kind an id is",
  },
  // ── Structure: a hidden view must be found, or it would be made twice ────
  "packages/database/src/utils/reconcile-workspace-from-definition.ts": {
    reads: 4,
    why: "the template reconcile matches live views by name, and knows a renamed one: a hidden one missed would be made a second time",
  },
  "packages/api/src/services/template-apply/template-home.ts": {
    reads: 1,
    why: "the one view a template names as the space's Home, found among the space's views by name or slug; nobody browses it",
  },
  "packages/api/src/services/template-apply/template-item-moves.ts": {
    reads: 2,
    why: "which view another template takes over, and which one a template dropped: a hidden one is still that template's",
  },
  "packages/database/src/utils/template-names.ts": {
    reads: 6,
    why: "which view is which template item, the Home view row read by id to retitle its block, the lock on the one renamed and on its space, whether another view has its old name, and which bento is the Home bento's (read with all the space's views, so a name a view holds is never taken): a hidden one is still the template's",
  },
  "packages/database/src/utils/create-workspace-from-definition.ts": {
    reads: 3,
    why: "building or resuming a space from its template, by name",
  },
  "packages/api/src/services/workspace-to-package-definition.ts": {
    reads: 1,
    why: "a template export carries the whole space",
  },
  "packages/api/src/services/workspace-composition.ts": {
    reads: 1,
    why: "a template that extends a space reads all of it",
  },
  "packages/api/src/services/workspace-retire-into.ts": {
    reads: 2,
    why: "moving a space off a template takes everything; the other finds, by name, those the target has from its extension",
  },
  "packages/api/src/services/workspace-declared-home.ts": {
    reads: 1,
    why: "resolves the start page a template declares, by name",
  },
  "packages/api/src/routers/hub-protocol/rest/workspaces.ts": {
    reads: 1,
    why: "finds the space's Home",
  },
  "packages/api/src/services/capabilities/marketplace-install.ts": {
    reads: 1,
    why: "is this package's view already installed",
  },
  "packages/api/src/services/capabilities/reconcile-standalone-configs-to-templates.ts":
    { reads: 1, why: "the reconcile of views installed on their own" },
  "packages/api/src/services/playbook-app/propose-app-from-playbook.ts": {
    reads: 2,
    why: "is the board it would propose already there",
  },
  "packages/api/src/services/import/vault-structure-context.ts": {
    reads: 2,
    why: "what an import must not make again",
  },
  "packages/api/src/services/surfaces/renderer-usage.ts": {
    reads: 1,
    why: "who uses a renderer: a hidden user would break unseen",
  },
  "packages/api/src/services/pod-hygiene/retire-profile.ts": {
    reads: 1,
    why: "what a kind's retirement touches",
  },
  "packages/api/src/services/profiles/space-relevance.ts": {
    reads: 1,
    why: "a fact about kinds; a hidden kind is decided before it",
  },
  // ── The search index holds every view; the hits are filtered when read ───
  "packages/search/src/services/indexing-service.ts": {
    reads: 2,
    why: "indexes; `withoutUnlistableEntityHits` drops hidden hits",
  },
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "__tripwires__") continue;
      walk(p, out);
    } else if (/\.ts$/.test(p) && !/\.(test|d)\.ts$/.test(p)) out.push(p);
  }
  return out;
}

const codeOf = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line))
    .join("\n");

const READ =
  /\.from\(\s*(?:schema\.)?views(?:Table)?\s*\)|\bquery\.views\s*\.findMany\(|\.findMany(?:<[^()]*?>)?\(\s*views\s*,/g;
const countReads = (code: string) => [...code.matchAll(READ)].length;
const countCalls = (code: string) =>
  [...code.matchAll(/await viewsShownWhere\(/g)].length;

describe("tripwire: a list of views leaves out what an off extension hides", () => {
  const files = SCANNED.flatMap((d) => walk(join(ROOT, d))).map((f) => ({
    file: relative(ROOT, f),
    code: codeOf(readFileSync(f, "utf8")),
  }));
  const found = new Map(
    files
      .map((f) => [f.file, countReads(f.code)] as const)
      .filter(([, n]) => n > 0)
  );

  it("sees each spelling of a read, and enough source (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(found.size).toBeGreaterThan(30);
    expect(countReads("db.select().from(views)")).toBe(1);
    expect(countReads("db.query.views.findMany({")).toBe(1);
    expect(
      countReads("scoped.findMany<{ id: string }>(views, { limit })")
    ).toBe(1);
    expect(countReads("db.query.views.findFirst({")).toBe(0);
    expect(countReads(codeOf(" * db.select().from(views)"))).toBe(0);
  });

  it("every file that reads many views says whether it lists them", () => {
    const wrong = [...new Set([...found.keys(), ...Object.keys(READERS)])]
      .filter((f) => (found.get(f) ?? 0) !== (READERS[f]?.reads ?? 0))
      .map((f) => `${f}: ${found.get(f) ?? 0} (said ${READERS[f]?.reads ?? 0})`)
      .sort();
    expect(
      wrong,
      "A read of many views changed. A list a person or an agent browses adds `await viewsShownWhere()` to its condition and counts in `lists`; anything else says why a hidden view must still be found."
    ).toEqual([]);
  });

  it("each list goes through the ONE condition, and nothing else does", () => {
    const calls = Object.fromEntries(
      files
        .map((f) => [f.file, countCalls(f.code)] as const)
        .filter(([, n]) => n > 0)
    );
    const said = Object.fromEntries(
      Object.entries(READERS).flatMap(([f, r]) =>
        r.lists ? [[f, r.lists]] : []
      )
    );
    expect(calls).toEqual(said);
  });

  it("only the helper reads what is hidden from the packs", () => {
    expect(
      files
        .filter((f) => /\.off\.hidden\.|off->'hidden'/.test(f.code))
        .map((f) => f.file)
        .sort()
    ).toEqual([
      "packages/api/src/services/extensions/hidden.ts",
      "packages/api/src/services/extensions/switch.ts",
    ]);
  });
});
