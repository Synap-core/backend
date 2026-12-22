/**
 * An import run's Items section, RENDERED (react-dom/server) against a tRPC
 * stub that answers `focusSessions.importRun`: loading draws its skeleton; a
 * failed read says so with a retry and is never drawn as an empty run; a
 * session that is not an import draws nothing; an import with nothing brought
 * in EXPLAINs; a run draws its reconcile line (no zero part), its groups in
 * the order that puts what needs the person first, the items waiting for
 * review as ONE door to Review (none when the header leads with it), each row
 * a door with its reason in vocabulary words, lists capped with "Show all N"
 * (named for a reader that hears it alone), what never reached the pod apart
 * from Failed, what needs a home, a re-import's changes and its folders
 * behind a disclosure; a French page has no English mark; the read is polled
 * only when the page says the run still moves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const SESSION = "6f1c2c1e-0000-4000-8000-000000000001";
const P = "6f1c2c1e-0000-4000-8000-0000000000aa";
const ENT = "6f1c2c1e-0000-4000-8000-0000000000bb";

const h = vi.hoisted(() => ({
  data: undefined as unknown,
  error: null as unknown,
  isLoading: false,
  asked: [] as unknown[],
  options: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    focusSessions: {
      importRun: {
        useQuery: (input: unknown, options: unknown) => {
          h.asked.push(input);
          h.options.push(options);
          return {
            data: h.data,
            error: h.error,
            isLoading: h.isLoading,
            refetch: () => undefined,
          };
        },
        useInfiniteQuery: () => ({
          data: undefined,
          error: null,
          hasNextPage: false,
          isFetching: false,
          isFetchingNextPage: false,
          fetchNextPage: () => undefined,
          refetch: () => undefined,
        }),
      },
    },
  },
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label, exit }: { label: string; exit: { href: string } }) => (
    <a href={exit.href}>{label}</a>
  ),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as never}</a>
  ),
}));

import { ImportRunSection } from "./import-run-section";
import { GROUP_ORDER, pathToShow } from "./import-run-model";

const id = (n: number) =>
  `6f1c2c1e-0000-4000-8000-${String(n).padStart(12, "0")}`;

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  title: `Note ${n}`,
  path: `Vault/Folder/note-${n}.md`,
  status: "created",
  reason: null,
  proposalId: null,
  opens: "source",
  ...over,
});

const entry = (rows: unknown[], total = rows.length) => ({
  total,
  rows,
  nextCursor: total > rows.length ? rows.length : null,
});

const counts = (over: Record<string, unknown> = {}) => ({
  source: 20,
  staged: 16,
  failed: 1,
  proposed: 2,
  waiting: 0,
  skipped: 1,
  created: 12,
  unchanged: 2,
  needsAHome: null,
  alreadyInPod: null,
  emptySkipped: null,
  unaccounted: 2,
  surplus: 0,
  structureFailed: null,
  notStructured: null,
  ...over,
});

const run = (over: Record<string, unknown> = {}) => ({
  status: "import",
  sessionId: SESSION,
  phase: null,
  counts: counts(),
  overviewRows: 5,
  items: {
    failed: entry([row(1, { status: "failed", reason: "ai_no_answer" })]),
    proposed: entry([
      row(3, { status: "proposed", proposalId: P, opens: "proposal" }),
      row(4, { status: "proposed", proposalId: P, opens: "proposal" }),
    ]),
    waiting: entry([]),
    skipped: entry([
      row(2, {
        status: "skipped",
        reason: "rejected",
        proposalId: P,
        opens: "proposal",
      }),
    ]),
    created: entry(
      [1, 2, 3, 4, 5].map((n) => row(10 + n)),
      12
    ),
  },
  needsAHome: null,
  reimport: null,
  folders: null,
  truncated: { items: false, proposals: false },
  ...over,
});

const draw = (
  props: { refetchMs?: number | false; reviewInHeader?: boolean } = {}
) => renderToStaticMarkup(<ImportRunSection sessionId={SESSION} {...props} />);

beforeEach(() => {
  h.data = undefined;
  h.error = null;
  h.isLoading = false;
  h.asked = [];
  h.options = [];
});
afterEach(() => setAmbientCatalogLocale("en"));

describe("ImportRunSection — states", () => {
  it("reads the run's one door", () => {
    h.data = run();
    draw();
    expect(h.asked[0]).toEqual({ sessionId: SESSION });
  });

  it("is read again only while the page says the run still moves", () => {
    h.data = run();
    draw();
    expect(h.options[0]).toMatchObject({ refetchInterval: false });
    draw({ refetchMs: 15_000 });
    expect(h.options[1]).toMatchObject({ refetchInterval: 15_000 });
  });

  it("holds its place with a skeleton while the read is in flight", () => {
    h.isLoading = true;
    const html = draw();
    expect(html).toContain("Loading its items");
    expect(html).toContain("shimmer-pulse");
  });

  it("a failed read is FAILED, with a retry, never an empty run", () => {
    h.error = new Error("boom");
    const html = draw();
    expect(html).toContain("This import’s items couldn’t be read.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Nothing brought in yet");
  });

  it("draws nothing for a session that is not an import run", () => {
    h.data = { status: "not_import", sessionId: SESSION };
    expect(draw()).toBe("");
  });

  it("EXPLAINs an import with nothing brought in and nothing recorded", () => {
    h.data = run({
      counts: counts({
        source: null,
        staged: 0,
        failed: 0,
        proposed: 0,
        skipped: 0,
        created: 0,
        unchanged: null,
        unaccounted: null,
        surplus: null,
      }),
      items: {
        failed: entry([]),
        proposed: entry([]),
        waiting: entry([]),
        skipped: entry([]),
        created: entry([]),
      },
    });
    expect(draw()).toContain(
      "Nothing brought in yet. Items appear here as the import sends them to the pod."
    );
  });
});

describe("ImportRunSection — a run", () => {
  it("says how the counts reconcile, no zero part, the gap marked", () => {
    h.data = run();
    const html = draw();
    expect(html).toContain("20 items in the source");
    expect(html).toContain("16 brought in");
    expect(html).toContain("2 unchanged since the last import");
    expect(html).not.toContain("more than the source listed");
    expect(html).not.toContain("more than the source listed");
    expect(html).not.toContain("need a home");
    // No header count that could disagree with the line ("99+" vs 214).
    expect(html).not.toContain("99+");
  });

  it("says what never reached the pod on its own line, with what to do, apart from Failed", () => {
    h.data = run();
    const html = draw();
    expect(html).toContain("2 never reached the pod.");
    expect(html).toContain("Run the same import again: only these are sent.");
    // Not a part of the reconcile line, and not drawn in Failed's tone.
    expect(html).not.toMatch(/ · 2 never reached the pod/);
    expect(html).toMatch(
      /text-status-stale"><svg[\s\S]*?<\/svg><span>2 never reached the pod\./
    );
    h.data = run({ counts: counts({ unaccounted: null }) });
    expect(draw()).not.toContain("never reached the pod");
  });

  it("puts what needs the person first, and omits an empty group", () => {
    h.data = run({
      needsAHome: { count: 1, paths: ["Inbox/x.md"] },
      counts: counts({ needsAHome: 1 }),
    });
    const html = draw();
    const at = (word: string) => html.indexOf(word);
    expect(at("Failed")).toBeGreaterThan(-1);
    expect(at("Failed")).toBeLessThan(at("Waiting for your review"));
    expect(at("Waiting for your review")).toBeLessThan(at(">Needs a home<"));
    expect(at(">Needs a home<")).toBeLessThan(at("Skipped"));
    expect(at("Skipped")).toBeLessThan(at("Created"));
    expect(html).not.toContain("Not created yet");
  });

  it("places every status the door answers (a new one fails here)", () => {
    expect([...GROUP_ORDER].sort()).toEqual(
      [...Object.keys(run().items), "needs_a_home"].sort()
    );
  });

  it("the items waiting for review are ONE door to Review, not a row each", () => {
    h.data = run();
    const html = draw();
    // The mark carries the count; no sentence repeats it.
    expect(html).not.toContain("2 items waiting for your review");
    expect(html).toContain(`href="/review?session=${SESSION}"`);
    expect(html).toContain("Review them");
    expect(html).not.toContain("Note 3");
    expect(html).not.toContain("Note 4");
  });

  it("draws no second door to Review when the header leads with it", () => {
    h.data = run();
    const html = draw({ reviewInHeader: true });
    expect(html).toContain("Waiting for your review");
    expect(html).not.toContain("Review them");
    expect(html).not.toContain(`href="/review?session=${SESSION}"`);
  });

  it("each row is a door with its reason in vocabulary words and what to do", () => {
    h.data = run();
    const html = draw();
    expect(html).toContain(`href="/proposal/${P}"`);
    expect(html).toContain(`/open/document/${id(1)}`);
    expect(html).toContain("The AI didn’t answer");
    expect(html).toContain("Fix what each one names");
    expect(html).toContain("Rejected");
  });

  it("names a gone source for what it is, never by a repeated reason", () => {
    h.data = run({
      items: {
        ...run().items,
        failed: entry([
          row(1, {
            status: "failed",
            reason: "source_gone",
            title: "",
            path: null,
            opens: null,
          }),
        ]),
      },
    });
    const html = draw();
    expect(html.match(/An item whose source was removed/g)).toHaveLength(1);
    expect(html).not.toContain("No longer in the pod");
  });

  it("hides a path that only repeats the title", () => {
    expect(pathToShow("Weekly review", "Vault/Weekly review.md")).toBeNull();
    expect(pathToShow("a.md", "Notes/a.md")).toBeNull();
    expect(pathToShow("Plan", "Vault/Projects/plan-v2.md")).toBe(
      "Vault/Projects/plan-v2.md"
    );
  });

  it("caps a list at the pod's overview rows, then offers Show all N", () => {
    h.data = run();
    const html = draw();
    expect(html.match(/Note 1[1-5]/g)).toHaveLength(5);
    expect(html).toContain("Show all 12");
    // Read alone (a screen reader's list of buttons), it names its list.
    expect(html).toContain('aria-label="Show all 12: Created"');
  });

  it("folds the unread-file count into Failed", () => {
    h.data = run({ counts: counts({ structureFailed: 3 }) });
    expect(draw()).not.toContain("files couldn’t be read");
    h.data = run({
      counts: counts({ structureFailed: 3, failed: 0 }),
      items: { ...run().items, failed: entry([]) },
    });
    expect(draw()).toContain("3 files couldn’t be read");
  });

  it("says how many files were imported as plain notes", () => {
    h.data = run({ counts: counts({ notStructured: null }) });
    expect(draw()).not.toContain("imported as plain note");
    h.data = run({ counts: counts({ notStructured: 2 }) });
    expect(draw()).toContain(
      "2 files imported as plain notes: nothing was drawn out of them"
    );
  });

  it("draws what needs a home, a re-import and the folders (behind a disclosure)", () => {
    h.data = run({
      needsAHome: { count: 3, paths: ["Inbox/x.md"] },
      counts: counts({ needsAHome: 3 }),
      reimport: {
        changed: 2,
        updated: 1,
        conflicts: 1,
        moved: 3,
        deletedInPod: 1,
        missing: 1,
        unchanged: 2,
        rows: {
          changed: [
            {
              path: "a.md",
              entityId: ENT,
              title: "A note",
              conflicts: 1,
              applied: false,
            },
            {
              path: "b.md",
              entityId: id(77),
              title: "B note",
              conflicts: 0,
              applied: true,
            },
            {
              path: "c.md",
              entityId: id(78),
              title: "C note",
              conflicts: 0,
              applied: false,
            },
          ],
          missing: [{ path: "gone.md", entityId: id(79), title: "Gone" }],
        },
      },
      folders: {
        folders: 2,
        folderNotes: 1,
        rows: [
          { path: "Projects", items: 4, handling: "folder-note" },
          { path: "Inbox", items: 2, handling: "tag" },
        ],
        truncated: false,
      },
    });
    const html = draw();
    expect(html).toContain("The pod found no space to put these in.");
    expect(html).toContain("Inbox/x.md");
    expect(html).toContain("Changed since the last import");
    expect(html).toContain(
      "2 changed · 1 conflict · 1 missing from the source"
    );
    // No row lists them on this door: not counted either.
    expect(html).not.toContain("3 moved");
    expect(html).not.toContain("deleted in the pod");
    expect(html).toContain(`/open/entity/${ENT}`);
    // No screen offers a choice: say what was done.
    expect(html).toContain("your pod version was kept");
    expect(html).not.toContain("choose what to keep");
    expect(html).toContain("Updated");
    expect(html).toContain("Not applied");
    expect(html).toContain("Missing from the source");
    expect(html).toContain(
      "Kept in your pod. Delete it if you removed the file on purpose."
    );
    expect(html).toContain("How its 2 folders were handled");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("folder note;");
  });
});

describe("ImportRunSection — a first import (S3 run 6121331d)", () => {
  it("says the linked records as a part of what was brought in, and omits a re-import with nothing to list", () => {
    h.data = run({
      counts: counts({
        source: 239,
        staged: 235,
        alreadyInPod: 14,
        emptySkipped: 4,
        unchanged: 0,
        unaccounted: 0,
        surplus: 0,
      }),
      reimport: {
        changed: 0,
        updated: 0,
        conflicts: 0,
        moved: 0,
        deletedInPod: 0,
        missing: 0,
        unchanged: 0,
        rows: { changed: [], missing: [] },
      },
    });
    const html = draw();
    // The line's text, its parts' marks taken out.
    const line = html
      .match(/<p class="text-\[12\.5px\] text-foreground\/70">(.*?)<\/p>/)?.[1]
      ?.replace(/<[^>]+>/g, "");
    expect(line).toBe(
      "239 items in the source · 235 brought in · 14 of them already in your pod, linked · 4 empty, nothing to import"
    );
    expect(html).not.toContain("more than the source listed");
    expect(html).not.toContain("Changed since the last import");
  });
});

describe("ImportRunSection — in French", () => {
  it("draws no English mark on a French page", () => {
    setAmbientCatalogLocale("fr");
    h.data = run({
      needsAHome: { count: 1, paths: ["Inbox/x.md"] },
      counts: counts({ needsAHome: 1 }),
    });
    const html = draw();
    expect(html).toContain("Attend votre examen");
    expect(html).toContain("Échec");
    expect(html).toContain("À ranger");
    expect(html).toContain("Les examiner");
    expect(html).toContain("16 reçus");
    expect(html).not.toContain("Waiting for your review");
    expect(html).not.toContain(">Created<");
    expect(html).not.toContain(">Failed<");
    expect(html).not.toContain("sans espace");
  });
});
