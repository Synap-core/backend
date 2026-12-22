/**
 * The command bar's contract (frame contract 22; the handed words, 38): the
 * messages between the host and the warm frame, and the lean answers of what
 * a bar reads.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_LIST_PARAMS,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_READ_OPS,
  COMMAND_BAR_MESSAGE_FIELDS,
  COMMAND_BAR_PAGE_FIELDS,
  COMMAND_BAR_PAGE_LIMITS,
  COMMAND_BAR_PAGES_MAX,
  COMMAND_BAR_QUERY_MAX,
  COMMAND_BAR_SLOT,
  COMMAND_BAR_DICTATED_MAX,
  COMMAND_BAR_HOST_ITEMS_MAX,
  FRAME_COMMAND_BAR_ITEM_TYPE,
  parseCommandBarItem,
  FRAME_COMMAND_BAR_DICTATE_TYPE,
  FRAME_COMMAND_BAR_DICTATED_TYPE,
  FRAME_COMMAND_BAR_MESSAGE_TYPES,
  FRAME_COMMAND_BAR_DISMISS_TYPE,
  FRAME_COMMAND_BAR_TYPE,
  commandBarDictatedMessage,
  parseCommandBarDictate,
  parseCommandBarDictated,
  FRAME_OPEN_KINDS,
  askAnswerAnswer,
  commandBarMessage,
  commandsListAnswer,
  entitiesRecentAnswer,
  isCommandBarDismiss,
  isCommandBarMessage,
  parseCommandBarMessage,
  pickBridgeParams,
  playbookParamsAnswer,
  searchRecordsAnswer,
} from "./index.js";

describe("the command bar's messages", () => {
  it("the slot is one name: the bundle default, the binding and the contentKind", () => {
    expect(COMMAND_BAR_SLOT).toBe("command-bar");
  });

  it("open and close carry the page's context, ids checked", () => {
    expect(
      commandBarMessage(true, {
        workspaceId: "w-1",
        projectId: null,
        anchor: { kind: "entity", id: "e-1" },
      })
    ).toEqual({
      type: FRAME_COMMAND_BAR_TYPE,
      open: true,
      context: {
        workspaceId: "w-1",
        projectId: null,
        anchor: { kind: "entity", id: "e-1" },
      },
    });
    expect(
      commandBarMessage(false, {
        workspaceId: "",
        projectId: "x".repeat(201),
        anchor: { kind: "entity", id: "" },
      }).context
    ).toEqual({ workspaceId: null, projectId: null, anchor: null });
  });

  it("a show carries the words handed to it (frame contract 38); a hide, or no words, carries none", () => {
    const page = { workspaceId: "w-1", projectId: null, anchor: null };
    expect(commandBarMessage(true, page, "crm")).toEqual({
      type: FRAME_COMMAND_BAR_TYPE,
      open: true,
      context: page,
      query: "crm",
    });
    expect(commandBarMessage(true, page, "")).not.toHaveProperty("query");
    expect(commandBarMessage(true, page)).not.toHaveProperty("query");
    expect(commandBarMessage(false, page, "crm")).not.toHaveProperty("query");
    expect(
      commandBarMessage(true, page, "x".repeat(COMMAND_BAR_QUERY_MAX + 9)).query
    ).toHaveLength(COMMAND_BAR_QUERY_MAX);
  });

  it("the frame parses a show / hide: the host's own messages, and nothing else", () => {
    const page = { workspaceId: "w-1", projectId: null, anchor: null };
    // What the host sends, read back as sent.
    for (const sent of [
      commandBarMessage(true, page, "crm"),
      commandBarMessage(true, page),
      commandBarMessage(false, page),
    ]) {
      expect(parseCommandBarMessage(sent)).toEqual(sent);
      expect(isCommandBarMessage(sent)).toBe(true);
    }
    // A context's ids are checked as the host checks them.
    expect(
      parseCommandBarMessage({
        type: FRAME_COMMAND_BAR_TYPE,
        open: true,
        context: { workspaceId: "", projectId: 7, anchor: { kind: "entity" } },
        query: "",
      })
    ).toEqual({
      type: FRAME_COMMAND_BAR_TYPE,
      open: true,
      context: { workspaceId: null, projectId: null, anchor: null },
    });
    // Words on a hide are no words.
    expect(
      parseCommandBarMessage({
        ...commandBarMessage(false, page),
        query: "crm",
      })
    ).toEqual(commandBarMessage(false, page));
    for (const other of [
      null,
      "synap:command-bar",
      [commandBarMessage(true, page)],
      { type: FRAME_COMMAND_BAR_DISMISS_TYPE, open: true, context: page },
      { type: FRAME_COMMAND_BAR_TYPE, open: "true", context: page },
      { type: FRAME_COMMAND_BAR_TYPE, open: true },
      { type: FRAME_COMMAND_BAR_TYPE, open: true, context: [page] },
      { type: FRAME_COMMAND_BAR_TYPE, open: true, context: page, query: 42 },
      {
        type: FRAME_COMMAND_BAR_TYPE,
        open: true,
        context: page,
        query: "x".repeat(COMMAND_BAR_QUERY_MAX + 1),
      },
    ]) {
      expect(parseCommandBarMessage(other)).toBeNull();
      expect(isCommandBarMessage(other)).toBe(false);
    }
  });

  describe("dictation (frame contract 52)", () => {
    const page = { workspaceId: "w-1", projectId: null, anchor: null };

    it("the types are in the contract's list", () => {
      expect(FRAME_COMMAND_BAR_MESSAGE_TYPES).toContain(
        "synap:command-bar:dictate"
      );
      expect(FRAME_COMMAND_BAR_MESSAGE_TYPES).toContain(
        "synap:command-bar:dictated"
      );
    });

    it("a show carries the capability flag; absent stays absent; a hide carries none", () => {
      expect(commandBarMessage(true, page, "", [], "available").dictation).toBe(
        "available"
      );
      expect(
        parseCommandBarMessage(
          commandBarMessage(true, page, "", [], "unavailable")
        )?.dictation
      ).toBe("unavailable");
      expect(commandBarMessage(true, page)).not.toHaveProperty("dictation");
      expect(
        commandBarMessage(false, page, "", [], "available")
      ).not.toHaveProperty("dictation");
      expect(
        parseCommandBarMessage({
          type: FRAME_COMMAND_BAR_TYPE,
          open: true,
          context: page,
          dictation: "maybe",
        })
      ).toBeNull();
    });

    it("the host parses a dictate request: a known action, nothing else", () => {
      for (const action of ["start", "stop", "cancel"]) {
        expect(
          parseCommandBarDictate({
            type: FRAME_COMMAND_BAR_DICTATE_TYPE,
            action,
          })
        ).toEqual({ type: FRAME_COMMAND_BAR_DICTATE_TYPE, action });
      }
      for (const other of [
        null,
        "synap:command-bar:dictate",
        [],
        { type: FRAME_COMMAND_BAR_DICTATE_TYPE },
        { type: FRAME_COMMAND_BAR_DICTATE_TYPE, action: "record" },
        { type: FRAME_COMMAND_BAR_DISMISS_TYPE, action: "start" },
      ]) {
        expect(parseCommandBarDictate(other)).toBeNull();
      }
    });

    it("the frame parses a dictated state; text only with idle, reason only with error", () => {
      expect(
        parseCommandBarDictated(
          commandBarDictatedMessage("idle", { text: "hi" })
        )
      ).toEqual({
        type: FRAME_COMMAND_BAR_DICTATED_TYPE,
        state: "idle",
        text: "hi",
      });
      expect(
        parseCommandBarDictated(
          commandBarDictatedMessage("error", { reason: "denied" })
        )
      ).toEqual({
        type: FRAME_COMMAND_BAR_DICTATED_TYPE,
        state: "error",
        reason: "denied",
      });
      expect(commandBarDictatedMessage("listening", { text: "x" })).toEqual({
        type: FRAME_COMMAND_BAR_DICTATED_TYPE,
        state: "listening",
      });
      expect(
        commandBarDictatedMessage("idle", {
          text: "x".repeat(COMMAND_BAR_DICTATED_MAX + 5),
        }).text
      ).toHaveLength(COMMAND_BAR_DICTATED_MAX);
      const t = FRAME_COMMAND_BAR_DICTATED_TYPE;
      for (const other of [
        null,
        [],
        { type: t },
        { type: t, state: "recording" },
        {
          type: t,
          state: "idle",
          text: "x".repeat(COMMAND_BAR_DICTATED_MAX + 1),
        },
        { type: t, state: "idle", text: "" },
        { type: t, state: "idle", text: 4 },
        { type: t, state: "listening", text: "hi" },
        { type: t, state: "error", reason: "nope" },
        { type: t, state: "idle", reason: "failed" },
      ]) {
        expect(parseCommandBarDictated(other)).toBeNull();
      }
    });
  });

  describe("the host's pages (frame contract 41)", () => {
    const page = { workspaceId: "w-1", projectId: null, anchor: null };
    const members = {
      id: "page:members",
      title: "Members",
      path: "/members",
      subtitle: "Team",
      keywords: ["people", "team"],
    };
    const data = {
      id: "page:data",
      title: "Data",
      path: "/data?scope=workspace:w-1",
    };

    it("are a field of the show message, each page with its fields in order", () => {
      expect(COMMAND_BAR_MESSAGE_FIELDS).toEqual([
        "open",
        "context",
        "query",
        "pages",
        "dictation",
        // Frame contract 55: the host's items, carried only when it has some.
        "items",
      ]);
      expect(COMMAND_BAR_PAGE_FIELDS).toEqual([
        "id",
        "title",
        "path",
        "subtitle",
        "keywords",
      ]);
    });

    it("a show carries them; a hide, none or an empty list carries none", () => {
      expect(commandBarMessage(true, page, "", [members, data])).toEqual({
        type: FRAME_COMMAND_BAR_TYPE,
        open: true,
        context: page,
        pages: [members, data],
      });
      expect(commandBarMessage(false, page, "", [members])).not.toHaveProperty(
        "pages"
      );
      expect(commandBarMessage(true, page, "", [])).not.toHaveProperty("pages");
      expect(commandBarMessage(true, page)).not.toHaveProperty("pages");
    });

    it("the host sends only pages on itself, within the limits, at most the cap", () => {
      const sent = commandBarMessage(true, page, "", [
        members,
        { ...members, id: "other", path: "https://evil.example/" },
        { ...members, id: "proto", path: "//evil.example/" },
        { ...members, id: "slash", path: "/\\evil.example" },
        { ...members, id: "", path: "/x" },
        {
          ...members,
          id: "long",
          title: "x".repeat(COMMAND_BAR_PAGE_LIMITS.title + 1),
        },
        { ...members, id: "empty-sub", subtitle: "", keywords: [] },
      ]);
      expect(sent.pages?.map((p) => p.id)).toEqual([
        "page:members",
        "empty-sub",
      ]);
      expect(sent.pages?.[1]).toEqual({
        id: "empty-sub",
        title: "Members",
        path: "/members",
      });
      const many = Array.from(
        { length: COMMAND_BAR_PAGES_MAX + 5 },
        (_, i) => ({
          id: `p${i}`,
          title: `Page ${i}`,
          path: `/p/${i}`,
        })
      );
      expect(commandBarMessage(true, page, "", many).pages).toHaveLength(
        COMMAND_BAR_PAGES_MAX
      );
    });

    it("the frame takes the pages the host sends, read back as sent", () => {
      const sent = commandBarMessage(true, page, "crm", [members, data]);
      expect(parseCommandBarMessage(sent)).toEqual(sent);
      // Pages on a hide are no pages.
      expect(
        parseCommandBarMessage({
          ...commandBarMessage(false, page),
          pages: [members],
        })
      ).toEqual(commandBarMessage(false, page));
      expect(
        parseCommandBarMessage({ ...commandBarMessage(true, page), pages: [] })
      ).toEqual(commandBarMessage(true, page));
    });

    it("the frame refuses whole a show whose pages are not the contract's", () => {
      const show = commandBarMessage(true, page);
      const L = COMMAND_BAR_PAGE_LIMITS;
      for (const pages of [
        "members",
        { 0: members },
        [members, null],
        [members, "page:data"],
        [{ ...members, path: "https://evil.example/members" }],
        [{ ...members, path: "//evil.example/members" }],
        [{ ...members, path: "/\\evil.example" }],
        [{ ...members, path: "members" }],
        [{ ...members, path: "/a b" }],
        [{ ...members, path: "/a\u0000b" }],
        [{ ...members, title: "" }],
        [{ ...members, title: 7 }],
        [{ ...members, id: "x".repeat(L.id + 1) }],
        [{ ...members, title: "x".repeat(L.title + 1) }],
        [{ ...members, path: `/${"x".repeat(L.path)}` }],
        [{ ...members, subtitle: 3 }],
        [{ ...members, subtitle: "x".repeat(L.subtitle + 1) }],
        [{ ...members, keywords: "people" }],
        [{ ...members, keywords: ["people", 3] }],
        [{ ...members, keywords: [""] }],
        [{ ...members, keywords: ["x".repeat(L.keyword + 1)] }],
        [
          {
            ...members,
            keywords: Array.from({ length: L.keywords + 1 }, () => "k"),
          },
        ],
        Array.from({ length: COMMAND_BAR_PAGES_MAX + 1 }, (_, i) => ({
          id: `p${i}`,
          title: `Page ${i}`,
          path: `/p/${i}`,
        })),
      ]) {
        expect(
          parseCommandBarMessage({ ...show, pages }),
          JSON.stringify(pages).slice(0, 80)
        ).toBeNull();
        expect(isCommandBarMessage({ ...show, pages })).toBe(false);
      }
    });
  });

  it("only the exact dismiss type closes the bar", () => {
    expect(isCommandBarDismiss({ type: FRAME_COMMAND_BAR_DISMISS_TYPE })).toBe(
      true
    );
    for (const other of [
      null,
      "synap:command-bar:dismiss",
      [FRAME_COMMAND_BAR_DISMISS_TYPE],
      { type: "synap:command-bar" },
      { type: "synap:navigate" },
    ])
      expect(isCommandBarDismiss(other)).toBe(false);
  });
});

describe("what a command bar reads (the table)", () => {
  it("names each op with its params, and never the lens", () => {
    expect(CELL_BRIDGE_READ_OPS["find.things"]).toEqual([
      "query",
      "catalogs",
      "limit",
    ]);
    expect(CELL_BRIDGE_READ_OPS["search.records"]).toEqual([
      "query",
      "collections",
      "entityTypes",
      // Frame contract 39: the view sub-filter.
      "viewTypes",
      "limit",
      "prefix",
    ]);
    expect(CELL_BRIDGE_READ_OPS["entities.recent"]).toEqual([
      "profileSlug",
      "limit",
    ]);
    expect(CELL_BRIDGE_READ_OPS["commands.list"]).toEqual(["limit"]);
    expect(CELL_BRIDGE_READ_OPS["playbooks.list"]).toContain("params");
  });

  it("the narrowing lists ride as one comma-separated string", () => {
    for (const name of ["catalogs", "collections", "entityTypes"])
      expect(CELL_BRIDGE_LIST_PARAMS.has(name)).toBe(true);
    expect(
      pickBridgeParams("find.things", {
        query: "brief",
        catalogs: ["documents", "playbooks"],
        workspaceId: "spoof",
      })
    ).toEqual({ query: "brief", catalogs: "documents,playbooks" });
  });

  it("the recents narrow under a project filter; the two searches are refused", () => {
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["entities.recent"]).toBe("filters");
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["commands.list"]).toBe("unaffected");
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["find.things"]).toBe("refused");
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["search.records"]).toBe("refused");
  });
});

describe("the lean answers", () => {
  it("search.records: rows only, never the indexed body; not a search throws", () => {
    expect(
      searchRecordsAnswer({
        results: [
          {
            id: "e-1",
            collection: "entities",
            document: { title: "Ada", entityType: "person", body: "secret" },
            highlights: [{ snippets: ["<mark>Ada</mark> Lovelace"] }],
          },
          {
            id: "d-1",
            collection: "documents",
            document: { name: "Notes" },
            libraryItem: { groupId: "g-1" },
          },
          { collection: "entities", document: {} },
        ],
        found: 3,
      })
    ).toEqual({
      hits: [
        {
          id: "e-1",
          collection: "entities",
          title: "Ada",
          kind: "person",
          workspaceId: null,
          snippet: "Ada Lovelace",
        },
        {
          id: "d-1",
          collection: "documents",
          title: "Notes",
          kind: null,
          workspaceId: null,
          snippet: null,
          libraryItem: { groupId: "g-1" },
        },
      ],
      found: 3,
    });
    expect(() => searchRecordsAnswer({ hits: [] })).toThrow();
  });

  it("entities.recent: id, title, kind, space and when it changed; not a list throws", () => {
    expect(
      entitiesRecentAnswer({
        items: [
          {
            id: "e-1",
            title: "Ada",
            type: "person",
            workspaceId: "w-1",
            updatedAt: "2026-12-09T10:00:00.000Z",
            properties: { secret: 1 },
          },
        ],
      })
    ).toEqual({
      items: [
        {
          id: "e-1",
          title: "Ada",
          profileSlug: "person",
          workspaceId: "w-1",
          updatedAt: "2026-12-09T10:00:00.000Z",
        },
      ],
    });
    expect(() => entitiesRecentAnswer({ rows: [] })).toThrow();
  });

  it("commands.list: the runnable projection, lean and capped; not a list throws", () => {
    const action = {
      verbId: "web.read",
      label: "Read a page",
      description: null,
      tool: "web",
      governance: "auto",
      enabled: true,
      executionMode: "auto",
      connection: { required: true, state: "connected", provider: "x" },
      kind: "read",
      parameters: { type: "object" },
    };
    const a = commandsListAnswer(
      [action, action, action],
      { workspaceId: "w" },
      2
    );
    expect(a.actions).toHaveLength(2);
    expect(a.actions[0]).toEqual({
      verbId: "web.read",
      label: "Read a page",
      description: null,
      tool: "web",
      governance: "auto",
      kind: "read",
      parameters: { type: "object" },
    });
    expect(a.lens).toEqual({ workspaceId: "w", podOnly: false });
    expect(commandsListAnswer([], { workspaceId: null }).lens.podOnly).toBe(
      true
    );
    expect(() =>
      commandsListAnswer({ actions: [] }, { workspaceId: null })
    ).toThrow();
  });

  it("a playbook's params: lean, a nameless one dropped, an unknown type is text", () => {
    expect(
      playbookParamsAnswer([
        {
          name: "topic",
          type: "choice",
          options: ["a", 2, ""],
          required: true,
        },
        { name: "n", type: "date" },
        { label: "nameless" },
      ])
    ).toEqual([
      {
        name: "topic",
        label: null,
        type: "choice",
        required: true,
        options: ["a"],
        description: null,
      },
      {
        name: "n",
        label: null,
        type: "text",
        required: false,
        options: [],
        description: null,
      },
    ]);
    expect(playbookParamsAnswer(null)).toEqual([]);
  });
});

describe("what a command bar runs and asks (frame contract 24)", () => {
  it("an action names the page it opens on, checked", () => {
    const action = {
      verbId: "summarize",
      skillId: "s-1",
      label: "Summarize",
      tool: null,
      governance: "propose",
      parameters: {},
    };
    const [skill, tool, bad] = commandsListAnswer(
      [
        { ...action, opens: { kind: "skill", id: "s-1" } },
        { ...action, opens: { kind: "tool", id: "t-1" } },
        { ...action, opens: { kind: "entity", id: "e-1" } },
      ],
      { workspaceId: "w" }
    ).actions;
    expect(skill!.opens).toEqual({ kind: "skill", id: "s-1" });
    expect(tool!.opens).toEqual({ kind: "tool", id: "t-1" });
    expect(bad).not.toHaveProperty("opens");
  });

  it("ask.answer: the sentence and its sources; a failed synthesis keeps the sources", () => {
    expect(CELL_BRIDGE_READ_OPS["ask.answer"]).toEqual(["query", "limit"]);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["ask.answer"]).toBe("refused");
    expect(
      askAnswerAnswer({
        answer: null,
        sources: [
          { substrate: "semantic", id: "e-1", title: "Launch", extra: 1 },
          { substrate: "semantic" },
        ],
        synthesisFailed: true,
        failureClass: "outage",
        degraded: ["semantic:vector-down", 3],
        verdict: "thin",
        routedTo: ["semantic"],
      })
    ).toEqual({
      answer: null,
      sources: [
        { substrate: "semantic", id: "e-1", title: "Launch", documentId: null },
      ],
      synthesisFailed: true,
      failureClass: "outage",
      degraded: ["semantic:vector-down"],
      verdict: "thin",
    });
    expect(() => askAnswerAnswer({ answer: "x" })).toThrow();
  });

  it("a frame opens the machinery's own pages through surface:open", () => {
    for (const kind of ["capability", "tool", "skill", "automation"])
      expect(FRAME_OPEN_KINDS).toContain(kind);
  });
});

describe("host items (frame contract 55)", () => {
  const ctx = { workspaceId: null, projectId: null, anchor: null };
  const theme = {
    id: "theme:dark",
    kind: "action" as const,
    label: "Switch to dark",
    icon: "moon",
    keywords: ["theme"],
  };

  it("a show carries each item that is one; a bad one is dropped alone, a twin id once, a hide carries none", () => {
    const items = [
      theme,
      { id: "bad", kind: "nope", label: "x" },
      { id: "long", kind: "place", label: "x".repeat(121) },
      { ...theme, label: "Twin" },
      { id: "p", kind: "place", label: "P", atRest: true, extra: 1 },
    ] as never;
    const shown = commandBarMessage(
      true,
      ctx,
      undefined,
      undefined,
      undefined,
      items
    );
    expect(shown.items).toEqual([
      theme,
      { id: "p", kind: "place", label: "P", atRest: true },
    ]);
    expect(parseCommandBarMessage({ ...shown, items })?.items).toEqual(
      shown.items
    );
    expect(
      commandBarMessage(false, ctx, undefined, undefined, undefined, items)
        .items
    ).toBeUndefined();
  });

  it("a show carries at most COMMAND_BAR_HOST_ITEMS_MAX", () => {
    const many = Array.from(
      { length: COMMAND_BAR_HOST_ITEMS_MAX + 5 },
      (_, i) => ({
        id: `i${i}`,
        kind: "place" as const,
        label: "L",
      })
    );
    expect(
      commandBarMessage(true, ctx, undefined, undefined, undefined, many).items
    ).toHaveLength(COMMAND_BAR_HOST_ITEMS_MAX);
  });

  it("an item pick is read only for an id the host sent", () => {
    const sent = new Set(["theme:dark"]);
    const pick = (id: unknown) =>
      parseCommandBarItem({ type: FRAME_COMMAND_BAR_ITEM_TYPE, id }, sent);
    expect(pick("theme:dark")).toEqual({
      type: FRAME_COMMAND_BAR_ITEM_TYPE,
      id: "theme:dark",
    });
    expect(pick("theme:light")).toBeNull();
    expect(pick(1)).toBeNull();
    expect(
      parseCommandBarItem({ type: "synap:navigate", id: "theme:dark" }, sent)
    ).toBeNull();
    expect(parseCommandBarItem(null, sent)).toBeNull();
  });
});
