/**
 * The cell page's versions, the pure half (`cell-versions-model.ts`): who may
 * keep a draft and who may approve (founder, 7 Dec 2026: only an owner or
 * admin of the space makes a version live; a pod admin for a pod-wide cell),
 * the ONE next move for each state, the version the page opens on, and what
 * a save sends. The rows are chosen where the rules could disagree: an
 * editor and an owner on the same version in review, a pod admin who is only
 * an editor of the space, a role that could not be read.
 */
import { describe, expect, it } from "vitest";
import {
  cellAuthority,
  cellMoves,
  defaultVersion,
  draftChanges,
  formDirty,
  formOf,
  headerMoveFilled,
  mayRevise,
  nextDraftVersion,
  parsedOr,
  versionMark,
  type CellAuthority,
  type CellVersionRow,
} from "./cell-versions-model";

const SPACE = "11111111-1111-4111-8111-111111111111";
const PROPOSAL = "22222222-2222-4222-8222-222222222222";

const roleIs = (role: string | null) => ({
  read: "ok" as const,
  roleIn: (id: string) => (id === SPACE ? role : null),
});

const OWNER = cellAuthority({
  workspaceId: SPACE,
  roles: roleIs("owner"),
  viewerIsPodAdmin: false,
});
const EDITOR = cellAuthority({
  workspaceId: SPACE,
  roles: roleIs("editor"),
  viewerIsPodAdmin: false,
});
const VIEWER = cellAuthority({
  workspaceId: SPACE,
  roles: roleIs("viewer"),
  viewerIsPodAdmin: false,
});
const UNREAD = cellAuthority({
  workspaceId: SPACE,
  roles: { read: "failed" },
  viewerIsPodAdmin: true,
});

const row = (
  version: number,
  state: CellVersionRow["state"],
  reviewProposalId: string | null = null
): CellVersionRow => ({
  version,
  state,
  reviewProposalId,
  createdAt: "2026-12-07T10:00:00Z",
});

describe("cellAuthority: who may keep a draft, who may approve", () => {
  it("an owner or admin of the space does both", () => {
    expect(OWNER).toEqual({ draft: "yes", approve: "yes", approver: "space" });
    expect(
      cellAuthority({
        workspaceId: SPACE,
        roles: roleIs("admin"),
        viewerIsPodAdmin: false,
      })
    ).toEqual({ draft: "yes", approve: "yes", approver: "space" });
  });

  it("an editor keeps drafts but never approves", () => {
    expect(EDITOR).toEqual({ draft: "yes", approve: "no", approver: "space" });
  });

  it("a pod admin who is only an editor of the space does not approve its cell (the pod's rule reads the space role)", () => {
    expect(
      cellAuthority({
        workspaceId: SPACE,
        roles: roleIs("editor"),
        viewerIsPodAdmin: true,
      }).approve
    ).toBe("no");
  });

  it("a viewer, or someone not in the space, does neither", () => {
    expect(VIEWER).toMatchObject({ draft: "no", approve: "no" });
    expect(
      cellAuthority({
        workspaceId: SPACE,
        roles: roleIs(null),
        viewerIsPodAdmin: false,
      })
    ).toMatchObject({ draft: "no", approve: "no" });
  });

  it("a pod-wide cell is a pod admin's, whatever the spaces say", () => {
    expect(
      cellAuthority({
        workspaceId: null,
        roles: { read: "failed" },
        viewerIsPodAdmin: true,
      })
    ).toEqual({ draft: "yes", approve: "yes", approver: "pod" });
    expect(
      cellAuthority({
        workspaceId: null,
        roles: roleIs("owner"),
        viewerIsPodAdmin: false,
      })
    ).toEqual({ draft: "no", approve: "no", approver: "pod" });
  });

  it("a role that could not be read (or is still read) is unknown, never a yes", () => {
    expect(UNREAD).toEqual({
      draft: "unknown",
      approve: "unknown",
      approver: "space",
    });
    expect(
      cellAuthority({
        workspaceId: SPACE,
        roles: { read: "loading" },
        viewerIsPodAdmin: true,
      }).approve
    ).toBe("unknown");
  });
});

const movesOf = (
  selected: CellVersionRow | null,
  authority: CellAuthority,
  extra: {
    dirty?: boolean;
    appliesToKind?: boolean;
    nextVersion?: number | null;
  } = {}
) =>
  cellMoves({
    selected,
    authority,
    dirty: extra.dirty ?? false,
    appliesToKind: extra.appliesToKind ?? false,
    nextVersion: extra.nextVersion === undefined ? 4 : extra.nextVersion,
  });

/** Every move anywhere on the page (the primary and the ⋯ menu). */
const allMoves = (m: ReturnType<typeof cellMoves>) =>
  [m.primary, ...m.menu].filter(Boolean).map((x) => x!.kind);

describe("cellMoves: the ONE next move for the selected version", () => {
  it("unsaved changes: Save draft vN (the number it will get), and nothing else until they are kept", () => {
    expect(movesOf(row(3, "draft"), EDITOR, { dirty: true })).toEqual({
      primary: { kind: "save", version: 4 },
      menu: [],
      waits: null,
    });
    // The versions unread: the number is not guessed.
    expect(
      movesOf(row(3, "draft"), EDITOR, { dirty: true, nextVersion: null })
        .primary
    ).toEqual({ kind: "save", version: null });
  });

  it("a saved draft gets one past the newest kept version; the first is v1", () => {
    expect(nextDraftVersion([])).toBe(1);
    expect(
      nextDraftVersion([row(2, "live"), row(5, "in_review"), row(3, "draft")])
    ).toBe(6);
  });

  it("a draft: Send for review; an editor reads who approves", () => {
    const m = movesOf(row(3, "draft"), EDITOR);
    expect(m.primary).toEqual({ kind: "send", version: 3 });
    expect(allMoves(m)).not.toContain("approve-now");
    expect(m.waits).toBe("approve");
  });

  it("a draft of an owner: Send for review first, Approve without review in ⋯", () => {
    const m = movesOf(row(3, "draft"), OWNER);
    expect(m.primary).toEqual({ kind: "send", version: 3 });
    expect(m.menu).toEqual([{ kind: "approve-now", version: 3 }]);
    expect(m.waits).toBeNull();
  });

  it("in review, for an owner: Approve vN through its review", () => {
    const m = movesOf(row(3, "in_review", PROPOSAL), OWNER);
    expect(m.primary).toEqual({
      kind: "approve-review",
      version: 3,
      proposalId: PROPOSAL,
    });
    expect(m.menu).toEqual([{ kind: "open-review", proposalId: PROPOSAL }]);
  });

  it("in review, for an editor: NO approve anywhere, and the page says who can", () => {
    const m = movesOf(row(3, "in_review", PROPOSAL), EDITOR);
    expect(m.primary).toBeNull();
    expect(allMoves(m)).toEqual(["open-review"]);
    expect(m.waits).toBe("approve");
  });

  it("a role that could not be read offers no act at all, and says so", () => {
    for (const state of ["draft", "in_review"] as const) {
      const m = movesOf(row(3, state, PROPOSAL), UNREAD);
      expect(allMoves(m)).not.toContain("approve-review");
      expect(allMoves(m)).not.toContain("approve-now");
      expect(allMoves(m)).not.toContain("send");
      expect(m.waits).toBe("unknown");
    }
    expect(
      movesOf(row(3, "draft"), UNREAD, { dirty: true }).primary
    ).toBeNull();
  });

  it("a viewer is offered nothing on a draft", () => {
    expect(allMoves(movesOf(row(3, "draft"), VIEWER))).toEqual([]);
  });

  it("live: Apply to a kind only for a cell made for a kind's card or detail", () => {
    expect(
      movesOf(row(2, "live"), OWNER, { appliesToKind: true }).primary
    ).toEqual({ kind: "apply" });
    expect(movesOf(row(2, "live"), OWNER).primary).toBeNull();
  });

  it("a step done (approved, an earlier version) offers nothing to make again", () => {
    expect(allMoves(movesOf(row(3, "approved"), OWNER))).toEqual([]);
    expect(allMoves(movesOf(row(1, "superseded"), OWNER))).toEqual([]);
  });

  it("no approve is ever offered to someone who cannot approve, in any state", () => {
    const states = [
      "live",
      "draft",
      "in_review",
      "approved",
      "superseded",
    ] as const;
    for (const who of [EDITOR, VIEWER, UNREAD]) {
      for (const state of states) {
        for (const dirty of [false, true]) {
          const kinds = allMoves(
            movesOf(row(3, state, PROPOSAL), who, {
              dirty,
              appliesToKind: true,
            })
          );
          expect(kinds).not.toContain("approve-review");
          expect(kinds).not.toContain("approve-now");
        }
      }
    }
  });
});

describe("the version the page opens on, and its mark", () => {
  it("the work in progress first, else the live one, else the newest", () => {
    expect(
      defaultVersion([row(1, "superseded"), row(2, "live"), row(3, "draft")], 2)
    ).toBe(3);
    expect(
      defaultVersion([row(3, "in_review", PROPOSAL), row(2, "live")], 2)
    ).toBe(3);
    expect(defaultVersion([row(1, "superseded"), row(2, "live")], 2)).toBe(2);
    expect(defaultVersion([row(4, "approved"), row(5, "live")], null)).toBe(5);
    expect(defaultVersion([], null)).toBeNull();
  });

  it("live is the good end, in review waits on someone, the rest is quiet", () => {
    expect(versionMark("live").kind).toBe("healthy");
    expect(versionMark("in_review").kind).toBe("stale");
    expect(versionMark("draft").kind).toBe("unknown");
    expect(versionMark("in_review").key).toBe("cells.version.state.in_review");
  });

  it("Revise as new draft: on any kept version but a draft, for whoever keeps drafts", () => {
    expect(mayRevise(row(2, "live"), EDITOR)).toBe(true);
    expect(mayRevise(row(3, "draft"), EDITOR)).toBe(false);
    expect(mayRevise(row(2, "live"), VIEWER)).toBe(false);
  });
});

describe("one filled button: the header's move steps back while a step it opened has its own", () => {
  it("filled by default; flat while the sheet it opened or the permissions card is open", () => {
    expect(
      headerMoveFilled({ move: "send", applying: false, askingToRun: false })
    ).toBe(true);
    expect(
      headerMoveFilled({ move: "apply", applying: true, askingToRun: false })
    ).toBe(false);
    // "Run with my data…" opened its card: its Run is the filled button.
    expect(
      headerMoveFilled({ move: "send", applying: false, askingToRun: true })
    ).toBe(false);
    expect(
      headerMoveFilled({ move: "apply", applying: false, askingToRun: true })
    ).toBe(false);
  });
});

describe("the person's JSON over what the version keeps", () => {
  it("parsed when it parses, null when empty, the kept value when broken", () => {
    expect(parsedOr('{"a":1}', "kept")).toEqual({ a: 1 });
    expect(parsedOr("  ", "kept")).toBeNull();
    expect(parsedOr("{nope", "kept")).toBe("kept");
  });
});

describe("what a save sends (`cells.versions.saveDraft` changes)", () => {
  const base = formOf({
    name: "Deal card",
    description: "Shows a deal.",
    rendererSource: "export default function C() { return null; }",
    configSchema: { type: "object", properties: { size: { type: "string" } } },
    reads: [{ op: "entities.get" }],
  });

  it("only what the person changed", () => {
    const out = draftChanges(
      { ...base, description: "Shows a deal's stage." },
      base
    );
    expect(out).toEqual({
      ok: true,
      changed: true,
      changes: { description: "Shows a deal's stage." },
    });
  });

  it("an emptied description clears it; JSON fields are sent parsed", () => {
    const out = draftChanges(
      {
        ...base,
        description: "  ",
        props: '{"type":"object"}',
        reads: '[{"op":"entities.list"}]',
      },
      base
    );
    expect(out).toEqual({
      ok: true,
      changed: true,
      changes: {
        description: null,
        configSchema: { type: "object" },
        reads: [{ op: "entities.list" }],
      },
    });
  });

  it("refuses an empty name or source, broken JSON, and props that are not an object", () => {
    const out = draftChanges(
      { ...base, name: " ", source: "", props: "[1]", reads: "{oops" },
      base
    );
    expect(out).toEqual({
      ok: false,
      problems: {
        name: "required",
        source: "required",
        props: "object",
        reads: "json",
      },
    });
  });

  it("the form as kept is not dirty, and sends nothing", () => {
    expect(formDirty(base, base)).toBe(false);
    expect(formDirty({ ...base, name: "Deal" }, base)).toBe(true);
    expect(draftChanges(base, base)).toEqual({
      ok: true,
      changed: false,
      changes: {},
    });
  });
});
