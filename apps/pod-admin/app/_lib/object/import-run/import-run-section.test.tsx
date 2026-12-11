/**
 * An import run's Items section, RENDERED (react-dom/server) against a tRPC
 * stub that answers `focusSessions.importRun`: loading draws its skeleton; a
 * failed read says so with a retry and is never drawn as an empty run; a
 * session that is not an import draws nothing; an import with nothing brought
 * in EXPLAINs; a run draws its reconcile line (no zero part), its groups in
 * the order that puts what needs the person first, the items waiting for
 * review as ONE door to Review, each row a door with its reason in vocabulary
 * words, lists capped with "Show all N", what needs a home, a re-import's
 * changes and its folders behind a disclosure.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const SESSION = "6f1c2c1e-0000-4000-8000-000000000001";
const P = "6f1c2c1e-0000-4000-8000-0000000000aa";
const ENT = "6f1c2c1e-0000-4000-8000-0000000000bb";

const h = vi.hoisted(() => ({
  data: undefined as unknown,
  error: null as unknown,
  isLoading: false,
  asked: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    focusSessions: {
      importRun: {
        useQuery: (input: unknown) => {
          h.asked.push(input);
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
  unaccounted: 2,
  surplus: 0,
  structureFailed: null,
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

const draw = () =>
  renderToStaticMarkup(<ImportRunSection sessionId={SESSION} />);

beforeEach(() => {
  h.data = undefined;
  h.error = null;
  h.isLoading = false;
  h.asked = [];
});

describe("ImportRunSection — states", () => {
  it("reads the run's one door", () => {
    h.data = run();
    draw();
    expect(h.asked[0]).toEqual({ sessionId: SESSION });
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
    expect(html).toContain("Retry");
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
    expect(html).toMatch(
      /class="text-status-stale">[^<]*2 never reached the pod/
    );
    expect(html).not.toContain("more than the source listed");
    expect(html).not.toContain("need a home");
    // No header count that could disagree with the line ("99+" vs 214).
    expect(html).not.toContain("99+");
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
    expect(html).not.toContain("Not built yet");
  });

  it("places every status the door answers (a new one fails here)", () => {
    expect([...GROUP_ORDER].sort()).toEqual(
      [...Object.keys(run().items), "needs_a_home"].sort()
    );
  });

  it("the items waiting for review are ONE door to Review, not a row each", () => {
    h.data = run();
    const html = draw();
    expect(html).toContain("2 items waiting for your review");
    expect(html).toContain(`href="/review?session=${SESSION}"`);
    expect(html).not.toContain("Note 3");
    expect(html).not.toContain("Note 4");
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

  it("names a gone source once, by its reason", () => {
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
    expect(html.match(/No longer in the pod/g)).toHaveLength(1);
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

  it("draws what needs a home, a re-import and the folders (behind a disclosure)", () => {
    h.data = run({
      needsAHome: { count: 3, paths: ["Inbox/x.md"] },
      counts: counts({ needsAHome: 3 }),
      reimport: {
        changed: 2,
        updated: 1,
        conflicts: 1,
        moved: 0,
        deletedInPod: 0,
        missing: 0,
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
          ],
          missing: [],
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
    expect(html).toContain("2 changed · 1 conflict");
    expect(html).not.toContain("0 moved");
    expect(html).toContain(`/open/entity/${ENT}`);
    expect(html).toContain("open it and choose what to keep");
    expect(html).toContain("Updated");
    expect(html).toContain("How its 2 folders were handled");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("folder note;");
  });
});
