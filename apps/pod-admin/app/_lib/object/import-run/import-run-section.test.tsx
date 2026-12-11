/**
 * An import run's Items section, RENDERED (react-dom/server) against a tRPC
 * stub that answers `focusSessions.importRun`: a failed read says so with a
 * retry and is never drawn as an empty run; a session that is not an import
 * draws nothing; an import with nothing staged EXPLAINs; a run draws its
 * reconcile line, its statuses in order (an empty one OMITTED), each row a
 * door with its reason, lists capped with "Show all N", and what needs a
 * home, a re-import's changes and its folders when the pod carries them.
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

const id = (n: number) =>
  `6f1c2c1e-0000-4000-8000-${String(n).padStart(12, "0")}`;

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  title: `Note ${n}`,
  path: `Vault/note-${n}.md`,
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

const run = (over: Record<string, unknown> = {}) => ({
  status: "import",
  sessionId: SESSION,
  phase: null,
  counts: {
    source: 20,
    staged: 16,
    failed: 1,
    skipped: 1,
    proposed: 2,
    waiting: 0,
    created: 12,
    unchanged: 2,
    unaccounted: 2,
    structureFailed: null,
  },
  items: {
    failed: entry([row(1, { status: "failed", reason: "is_unavailable" })]),
    skipped: entry([
      row(2, {
        status: "skipped",
        reason: "rejected",
        proposalId: P,
        opens: "proposal",
      }),
    ]),
    proposed: entry([
      row(3, { status: "proposed", proposalId: P, opens: "proposal" }),
      row(4, { status: "proposed", proposalId: P, opens: "proposal" }),
    ]),
    waiting: entry([]),
    created: entry(
      [1, 2, 3, 4, 5].map((n) => row(10 + n)),
      12
    ),
  },
  proposals: [{ id: P, status: "pending", items: 4 }],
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

  it("draws nothing while the read is in flight", () => {
    h.isLoading = true;
    expect(draw()).toBe("");
  });

  it("a failed read is FAILED, with a retry, never an empty run", () => {
    h.error = new Error("boom");
    const html = draw();
    expect(html).toContain("Its items couldn’t be read.");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Nothing staged yet");
  });

  it("draws nothing for a session that is not an import run", () => {
    h.data = { status: "not_import", sessionId: SESSION };
    expect(draw()).toBe("");
  });

  it("EXPLAINs an import with nothing staged and nothing recorded", () => {
    h.data = run({
      counts: {
        source: null,
        staged: 0,
        failed: 0,
        skipped: 0,
        proposed: 0,
        waiting: 0,
        created: 0,
        unchanged: null,
        unaccounted: null,
        structureFailed: null,
      },
      items: {
        failed: entry([]),
        skipped: entry([]),
        proposed: entry([]),
        waiting: entry([]),
        created: entry([]),
      },
    });
    expect(draw()).toContain("Nothing staged yet");
  });
});

describe("ImportRunSection — a run", () => {
  it("says how the counts reconcile, the unaccounted ones marked", () => {
    h.data = run();
    const html = draw();
    expect(html).toContain("20 in the source");
    expect(html).toContain("16 staged");
    expect(html).toContain("2 unchanged since the last import");
    expect(html).toMatch(
      /class="text-status-stale">[^<]*2 the pod has no record of/
    );
  });

  it("lists failed and skipped first, each with its reason; omits an empty status", () => {
    h.data = run();
    const html = draw();
    const at = (word: string) => html.indexOf(word);
    expect(at("Failed")).toBeGreaterThan(-1);
    expect(at("Failed")).toBeLessThan(at("Skipped"));
    expect(at("Skipped")).toBeLessThan(at("Created"));
    expect(html).not.toContain("Waiting");
    expect(html).toContain("Is unavailable");
    expect(html).toContain("Rejected");
  });

  it("each row is a door: a proposal's review, else its source", () => {
    h.data = run();
    const html = draw();
    expect(html).toContain(`href="/proposal/${P}"`);
    expect(html).toContain(`/open/document/${id(1)}`);
  });

  it("caps a list at five, then offers Show all N", () => {
    h.data = run();
    const html = draw();
    expect(html.match(/Note 1[1-5]/g)).toHaveLength(5);
    expect(html).toContain("Show all 12");
  });

  it("draws what needs a home, a re-import and the folders when the pod carries them", () => {
    h.data = run({
      needsAHome: { count: 3, paths: ["Inbox/x.md"] },
      reimport: {
        changed: 1,
        updated: 0,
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
              proposalId: P,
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
    expect(html).toContain("Needs a home");
    expect(html).toContain("Inbox/x.md");
    expect(html).toContain("Changed since the last import");
    expect(html).toContain(`/open/entity/${ENT}`);
    expect(html).toContain("1 field changed in the pod too");
    expect(html).toContain("1 folder has a folder note");
    expect(html).toContain("Folder note");
  });
});
