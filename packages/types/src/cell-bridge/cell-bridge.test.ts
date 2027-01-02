import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_READ_OP_NAMES,
  CELL_BRIDGE_SDK,
  CELL_BRIDGE_SPACE_READ_OPS,
  CELL_BRIDGE_WRITE_REFUSED,
  CELL_FRAME_MAX_BYTES,
  CELL_FRAME_SANDBOX,
  CELL_FRAME_THEMED_BASE,
  FRAME_OPEN_KINDS,
  FRAME_OPEN_SLUG_KINDS,
  buildCellFrameCsp,
  buildPrintedPageCsp,
  buildCellModuleFrameCsp,
  cellBridgeReadRefusal,
  cellFrameHeadBlock,
  frameExternalOrigins,
  frameTokensCss,
  frameUsesTokens,
  htmlByteLength,
  isCellBridgeReadOp,
  narrowHomeToSpace,
  parseCellBridgeMessage,
  pickBridgeParams,
  parseCellFrameViewNarrow,
  CELL_BRIDGE_BATCH_MAX,
  cellBridgeListKeys,
  projectPillarsAnswer,
  automationsListAnswer,
  automationRunsAnswer,
  automationGetAnswer,
  automationRunAnswer,
  playbookGetAnswer,
  sessionGetAnswer,
  capabilityGetAnswer,
  AUTOMATION_FRAME_MAX_NODES,
  playbooksListAnswer,
  surfacesOfAnswer,
  connectionsListAnswer,
  capabilitiesListAnswer,
  spaceHealthAnswer,
  podForecastsAnswer,
  podHealthAnswer,
  POD_HEALTH_MAX_SAMPLE,
  POD_HEALTH_TREND_DAYS,
  POD_FORECAST_MAX_POINTS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  wrapHtmlForFrame,
  CELL_BRIDGE_VIEW_OFFSET_MAX,
  CELL_BRIDGE_VIEW_PAGE_MAX,
  cellBridgeViewPage,
} from "./index.js";

/** The policy as directive → sources, parsed from the built string. */
function directives(csp: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of csp.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name, sources.join(" "));
  }
  return out;
}

/** Every source the policy names, across all its directives. */
function sources(csp: string): string[] {
  return [...directives(csp).values()]
    .flatMap((s) => s.split(" "))
    .filter(Boolean);
}
/** A source that is a keyword or a bare scheme with no host: never an origin. */
const NOT_AN_ORIGIN = /^(?:'none'|'unsafe-inline'|data:|blob:)$/;

describe("the frame's Content Security Policy (THE one policy, decision R3)", () => {
  it("is exactly the desktop's policy, plus an explicit frame-src 'none'", () => {
    expect(buildCellFrameCsp()).toBe(
      "default-src 'none'; " +
        "script-src 'unsafe-inline'; " +
        "style-src 'unsafe-inline'; " +
        "img-src data: blob:; " +
        "font-src data:; " +
        "connect-src 'none'; " +
        "form-action 'none'; " +
        "base-uri 'none'; " +
        "frame-src 'none'"
    );
  });

  it("lets only a cell that plays media play what it was handed, and never an address", () => {
    for (const csp of [
      buildCellFrameCsp(),
      buildPrintedPageCsp(),
      buildCellModuleFrameCsp(["https://api.example.com"]),
    ])
      expect(csp).not.toContain("media-src");
    const plays = buildCellModuleFrameCsp(["https://api.example.com"], {
      media: true,
    });
    expect(directives(plays).get("media-src")).toBe("blob:");
  });

  it("names no origin at all: no script CDN, no font host, no image host", () => {
    for (const source of sources(buildCellFrameCsp())) {
      expect(source).toMatch(NOT_AN_ORIGIN);
    }
  });

  it("gives the page no network path: connect-src names no host", () => {
    const d = directives(buildCellFrameCsp());
    expect(d.get("connect-src")).toBe("'none'");
    expect(d.get("default-src")).toBe("'none'");
    expect(d.get("form-action")).toBe("'none'");
    expect(d.get("frame-src")).toBe("'none'");
    expect(d.get("base-uri")).toBe("'none'");
  });

  it("never allows eval or a wildcard", () => {
    const csp = buildCellFrameCsp();
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("*");
  });
  it("the sandbox grants scripts and nothing else", () => {
    expect(CELL_FRAME_SANDBOX).toBe("allow-scripts");
  });

  it("caps a page at 2 MB, measured in UTF-8 bytes", () => {
    expect(CELL_FRAME_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(htmlByteLength("abc")).toBe(3);
    expect(htmlByteLength("é")).toBe(2);
    expect(htmlByteLength("€")).toBe(3);
    expect(htmlByteLength("😀")).toBe(4);
  });
});

describe("the module cell's policy: the same policy, plus blob: modules and approved hosts", () => {
  it("with no approved host, is the web ViewFrame's policy plus frame-src 'none'", () => {
    expect(buildCellModuleFrameCsp()).toBe(
      "default-src 'none'; " +
        "script-src blob: 'unsafe-inline'; " +
        "style-src 'unsafe-inline'; " +
        "img-src data: blob:; " +
        "font-src data:; " +
        "connect-src blob:; " +
        "form-action 'none'; " +
        "base-uri 'none'; " +
        "frame-src 'none'"
    );
  });

  it("differs from the page policy only where a module needs it", () => {
    const page = directives(buildCellFrameCsp());
    const mod = directives(
      buildCellModuleFrameCsp(["https://api.example.com"])
    );
    expect([...mod.keys()]).toEqual([...page.keys()]);
    const changed = [...page.keys()].filter((k) => page.get(k) !== mod.get(k));
    expect(changed.sort()).toEqual(["connect-src", "img-src", "script-src"]);
    // No remote SCRIPT origin, ever: an approved host reads and draws, it never runs code.
    expect(mod.get("script-src")).toBe("blob: 'unsafe-inline'");
    expect(mod.get("connect-src")).toBe("blob: https://api.example.com");
    expect(mod.get("img-src")).toBe("data: blob: https://api.example.com");
  });

  it("keeps only clean origins: a wildcard, a path, credentials or junk is dropped", () => {
    expect(
      frameExternalOrigins([
        "https://*",
        "https://*.cdn.tld",
        "https://%2a.com",
        "https://%2A.cdn.tld",
        "https://\uFF0A.com",
        "https://a,b.com",
        "https://api.example.com/v1",
        "https://user:pw@api.example.com",
        "javascript:alert(1)",
        "not a url",
        "https://api.example.com?x=1",
        " https://api.example.com ",
        "https://api.example.com",
        "wss://live.example.com",
      ])
    ).toEqual(["https://api.example.com", "wss://live.example.com"]);
  });

  it("keeps every plain host: a name, an accented one, a port, an address", () => {
    expect(
      frameExternalOrigins([
        "https://my_files.example.com",
        "https://caf\u00e9.example",
        "https://API.example.com:8443",
        "https://[2001:db8::1]",
      ])
    ).toEqual([
      "https://my_files.example.com",
      "https://xn--caf-dma.example",
      "https://api.example.com:8443",
      "https://[2001:db8::1]",
    ]);
  });
});

describe("wrapHtmlForFrame — the policy comes before any byte of the page", () => {
  const head = cellFrameHeadBlock();
  const META = '<meta http-equiv="Content-Security-Policy"';

  it("the head block opens with the policy meta, then the SDK", () => {
    expect(head.startsWith(META)).toBe(true);
    expect(head.indexOf("<script>")).toBeGreaterThan(head.indexOf(META));
    expect(head).toContain(`content="${buildCellFrameCsp()}"`);
  });

  it("a full document: only its doctype stays ahead of the policy", () => {
    const page =
      '<!DOCTYPE html>\n<html lang="en"><head><title>R</title><script>run()</script></head><body>Hi</body></html>';
    const out = wrapHtmlForFrame(page);
    expect(out.startsWith(`<!DOCTYPE html>${head}`)).toBe(true);
    expect(out.slice(`<!DOCTYPE html>${head}`.length)).toBe(
      page.slice("<!DOCTYPE html>".length)
    );
    expect(out.indexOf(META)).toBeLessThan(out.indexOf("run()"));
  });

  it("a page with no <head> (a fragment) still gets the policy first", () => {
    const out = wrapHtmlForFrame("<div>chart</div><script>draw()</script>");
    expect(out.startsWith(META)).toBe(true);
    expect(out.endsWith("<div>chart</div><script>draw()</script>")).toBe(true);
  });

  it("a decoy <head> in a comment cannot push the policy into the comment", () => {
    const out = wrapHtmlForFrame(
      "<!-- <head> --><html><head><script>x()</script></head></html>"
    );
    expect(out.startsWith(META)).toBe(true);
    expect(out.indexOf(META)).toBeLessThan(out.indexOf("<!--"));
  });

  it("a doctype is matched only at the very start (BOM and whitespace allowed)", () => {
    expect(
      wrapHtmlForFrame("\uFEFF  <!doctype html><p>a</p>").startsWith(
        `\uFEFF  <!doctype html>${META}`
      )
    ).toBe(true);
    // A doctype later in the page is the author's text, not a lead.
    expect(wrapHtmlForFrame("<p>a</p><!doctype html>").startsWith(META)).toBe(
      true
    );
  });
});

describe("the in-frame SDK", () => {
  it("is a script that parses, with no closing script tag or comment opener", () => {
    expect(() => new Function(CELL_BRIDGE_SDK)).not.toThrow();
    expect(CELL_BRIDGE_SDK.toLowerCase()).not.toContain("</script");
    expect(CELL_BRIDGE_SDK).not.toContain("<!--");
  });

  /** Runs the SDK against a fake frame window; returns its handles. */
  function boot() {
    const listeners: Array<(e: { source: unknown; data: unknown }) => void> =
      [];
    const posted: Array<{ msg: Record<string, unknown>; target: string }> = [];
    const parent = {
      postMessage: (msg: Record<string, unknown>, target: string) =>
        posted.push({ msg, target }),
    };
    const win: Record<string, unknown> = {
      parent,
      addEventListener: (
        type: string,
        fn: (e: { source: unknown; data: unknown }) => void
      ) => {
        if (type === "message") listeners.push(fn);
      },
    };
    new Function("window", CELL_BRIDGE_SDK)(win);
    const synap = win.synap as {
      bridge: string;
      ops: readonly string[];
      query: (op: string, params?: unknown) => Promise<unknown>;
      mutate: (op: string, payload?: unknown) => Promise<unknown>;
      opens: readonly string[];
      open: (kind: unknown, id: unknown) => void;
    };
    const deliver = (source: unknown, data: unknown) =>
      listeners.forEach((fn) => fn({ source, data }));
    return { synap, posted, parent, deliver };
  }

  it("query posts synap:query to the parent and resolves with the matching answer", async () => {
    const { synap, posted, parent, deliver } = boot();
    expect(synap.ops).toEqual(CELL_BRIDGE_READ_OP_NAMES);
    const answer = synap.query("entities.list", { profileSlug: "task" });
    expect(posted).toHaveLength(1);
    const { msg, target } = posted[0]!;
    expect(target).toBe("*");
    expect(msg).toMatchObject({
      type: "synap:query",
      operation: "entities.list",
      params: { profileSlug: "task" },
    });
    deliver(parent, {
      type: "synap:query:result",
      id: msg.id,
      data: { items: [1] },
    });
    await expect(answer).resolves.toEqual({ items: [1] });
  });

  it("an answer from anything but the parent is ignored", async () => {
    const { synap, posted, parent, deliver } = boot();
    const answer = synap.query("views.list");
    const id = posted[0]!.msg.id;
    deliver(
      { not: "the parent" },
      { type: "synap:query:result", id, data: "forged" }
    );
    deliver(parent, { type: "synap:query:result", id, data: "real" });
    await expect(answer).resolves.toBe("real");
  });

  it("an error answer rejects; a write is sent as synap:mutate and its refusal rejects", async () => {
    const { synap, posted, parent, deliver } = boot();
    const read = synap.query("entities.get", { id: "x" });
    deliver(parent, {
      type: "synap:query:result",
      id: posted[0]!.msg.id,
      error: "Not found",
    });
    await expect(read).rejects.toThrow("Not found");
    const write = synap.mutate("update_entity", { id: "x" });
    expect(posted[1]!.msg).toMatchObject({
      type: "synap:mutate",
      operation: "update_entity",
      payload: { id: "x" },
    });
    deliver(parent, {
      type: "synap:mutate:result",
      id: posted[1]!.msg.id,
      status: "denied",
      error: CELL_BRIDGE_WRITE_REFUSED,
    });
    await expect(write).rejects.toThrow(CELL_BRIDGE_WRITE_REFUSED);
  });

  it("open asks the parent to open one object by kind and id, and waits for nothing", () => {
    const { synap, posted } = boot();
    expect(synap.opens).toEqual([
      ...FRAME_OPEN_KINDS,
      ...FRAME_OPEN_SLUG_KINDS,
    ]);
    const id = "22222222-2222-4222-8222-222222222222";
    expect(synap.open("session", id)).toBeUndefined();
    expect(posted).toEqual([
      {
        msg: {
          type: "synap:surface:open",
          surface: { kind: "object", objectKind: "session", objectId: id },
        },
        target: "*",
      },
    ]);
  });
});

describe("the host's tokens in the frame", () => {
  const META = '<meta http-equiv="Content-Security-Policy"';

  it("come right after the policy, before the SDK and every byte of the page", () => {
    const out = wrapHtmlForFrame("<style>p{color:red}</style><p>a</p>", {
      tokens: ":root{--synap-ink:#111}",
    });
    expect(out.startsWith(META)).toBe(true);
    const tokens = out.indexOf(
      "<style data-synap-tokens>:root{--synap-ink:#111}</style>"
    );
    expect(tokens).toBeGreaterThan(out.indexOf(META));
    expect(tokens).toBeLessThan(out.indexOf("<script>"));
    expect(tokens).toBeLessThan(out.indexOf("p{color:red}"));
  });

  it("cannot end their own element", () => {
    const head = cellFrameHeadBlock({ tokens: "a{b:c}</style><script>x()" });
    expect(head).toContain("a{b:c}<\\/style><script>x()</style>");
    expect(head.match(/<\/style>/g)).toHaveLength(1);
  });

  it("without tokens the frame is the one it always was", () => {
    expect(cellFrameHeadBlock({ tokens: "" })).toBe(cellFrameHeadBlock());
    expect(cellFrameHeadBlock()).not.toContain("<style");
  });

  it("frameTokensCss: every --synap-* name the host declares, at the value the host computes now", () => {
    const rule = (...names: string[]) => ({ style: names });
    const sheets = [
      {
        cssRules: [
          rule("--synap-bg", "color", "--other-x"),
          rule("--synap-ink"),
        ],
      },
      // A media or layer group: its rules are walked too.
      { cssRules: [{ cssRules: [rule("--synap-bg", "--synap-accent")] }] },
      // Another origin's sheet throws on read: it holds no token of ours.
      {
        get cssRules(): never {
          throw new Error("SecurityError");
        },
      },
    ];
    const values: Record<string, string> = {
      "--synap-bg": " #0b0b0c ",
      "--synap-ink": "#f4f1ea",
      "--synap-accent": "",
    };
    const css = frameTokensCss(sheets, {
      getPropertyValue: (name) => values[name] ?? "",
    });
    expect(css).toBe(":root{--synap-bg:#0b0b0c;--synap-ink:#f4f1ea}");
  });

  it("frameTokensCss: a host that declares no token hands in nothing", () => {
    expect(
      frameTokensCss([{ cssRules: [{ style: ["color"] }] }], {
        getPropertyValue: () => "red",
      })
    ).toBe("");
  });
});

/*
 * The themed base (diagnosis 906929e9-7620-4ad7-af76-7fca174cc56b, 3a): a
 * page that draws with the host's tokens gets the reader's surface, text
 * colour and body font behind it; every other page is framed as before. The
 * fixtures are the shapes of the real cards and pages on the pod (7 Dec 2026).
 */
describe("the themed base: the host owns the frame, the author owns the content", () => {
  const TOKENS = ":root{--synap-background:#26211c;--synap-color:#f4ecdc}";
  const BASE = `<style data-synap-base>${CELL_FRAME_THEMED_BASE}</style>`;
  // A generated card as the skill taught it: transparent body, token text.
  const CARD =
    "<!DOCTYPE html><html><head><style>body { background: transparent; color: var(--synap-foreground); }</style></head><body><div class=card>Léa</div></body></html>";
  // A card that paints its own dark page with no token (code-intelligence-graph).
  const OWN_DARK =
    "<!DOCTYPE html><html><head><style>body { background: #0f1117; color: #e2e8f0; }</style></head><body>graph</body></html>";
  // A report that reads the tokens AND paints its own body (D1 v2 design page).
  const OWN_BODY =
    "<!doctype html><html><head><style>html,body{margin:0}body{background:var(--synap-background);color:var(--synap-foreground)}</style></head><body>report</body></html>";

  it("a page that reads the tokens gets the base, after the tokens and before every byte the author wrote", () => {
    const out = wrapHtmlForFrame(CARD, { tokens: TOKENS });
    const tokens = out.indexOf("<style data-synap-tokens>");
    const base = out.indexOf(BASE);
    expect(tokens).toBeGreaterThan(-1);
    expect(base).toBeGreaterThan(tokens);
    expect(base).toBeLessThan(out.indexOf("<script>"));
    expect(base).toBeLessThan(out.indexOf("body { background: transparent"));
    expect(out.startsWith("<!DOCTYPE html>")).toBe(true);
  });

  it("paints the reader's surface, text colour and body font, at zero specificity and never !important", () => {
    expect(CELL_FRAME_THEMED_BASE).toBe(
      ":where(html){background:var(--synap-background);color:var(--synap-color);font-family:var(--synap-font-body)}"
    );
    // `:where()` has no specificity: any author rule on html, body or a class
    // outranks it, and it sits before them, so it loses every tie too.
    expect(CELL_FRAME_THEMED_BASE.startsWith(":where(html){")).toBe(true);
    expect(CELL_FRAME_THEMED_BASE).not.toContain("!important");
    expect(CELL_FRAME_THEMED_BASE).not.toMatch(/(^|[,}])\s*(html|body)\s*\{/);
  });

  it("a page that paints its own background with no token is framed byte for byte as before", () => {
    expect(wrapHtmlForFrame(OWN_DARK, { tokens: TOKENS })).toBe(
      "<!DOCTYPE html>" +
        cellFrameHeadBlock({ tokens: TOKENS }) +
        OWN_DARK.slice("<!DOCTYPE html>".length)
    );
    expect(wrapHtmlForFrame(OWN_DARK, { tokens: TOKENS })).not.toContain(
      "data-synap-base"
    );
  });

  it("a page that reads the tokens and paints its own body keeps every rule it wrote, unchanged and after the base", () => {
    const out = wrapHtmlForFrame(OWN_BODY, { tokens: TOKENS });
    const authored = OWN_BODY.slice("<!doctype html>".length);
    expect(out.endsWith(authored)).toBe(true);
    expect(out.indexOf(BASE)).toBeLessThan(out.indexOf(authored));
    // The only bytes added for it are the base itself.
    expect(out.replace(BASE, "")).toBe(
      "<!doctype html>" + cellFrameHeadBlock({ tokens: TOKENS }) + authored
    );
  });

  it("no tokens handed in: no base, even for a page that reads them (a base with no values paints nothing honest)", () => {
    expect(wrapHtmlForFrame(CARD)).not.toContain("data-synap-base");
    expect(wrapHtmlForFrame(CARD, { tokens: "" })).not.toContain(
      "data-synap-base"
    );
  });

  it("frameUsesTokens: a var(--synap-…) read, nothing else", () => {
    expect(frameUsesTokens(CARD)).toBe(true);
    expect(
      frameUsesTokens("<p style='color: var( --synap-color )'>a</p>")
    ).toBe(true);
    expect(frameUsesTokens(OWN_DARK)).toBe(false);
    // Declaring a token of its own is not wearing the host's.
    expect(frameUsesTokens(":root{--synap-x:red}")).toBe(false);
  });
});

describe("the read allowlist", () => {
  it("is the desktop's view-frame reads (with the lens page), documents.get, flow.of, the work reads, one question of a session, one request, a view adapter's reads, what a space runs and what it connects to, what the pod forecasts, the pod's maps, what it holds by kind, the whole graph, the work graph, what a command bar reads, the links leaving some things, what happened and what is dated in a window, a channel's room, nothing more", () => {
    expect([...CELL_BRIDGE_READ_OP_NAMES].sort()).toEqual(
      [
        "entities.list",
        "entities.count",
        "entities.aggregate",
        "entities.get",
        "views.list",
        "profiles.list",
        "lifecycle.board",
        "lifecycle.throughput",
        "attention.needsYou",
        "attention.count",
        "attention.needsYouCount",
        "resources.recentOpened",
        "launcher.get",
        "sessions.list",
        "lifecycle.home",
        "lifecycle.moving",
        "lens.page",
        "documents.get",
        // Frame contract 68.
        "comments.threads",
        "flow.of",
        "sessions.get",
        "sessions.ask",
        // Frame contract 63.
        "sessions.openAsks",
        "proposals.get",
        "playbook.process",
        "playbook.scorecard",
        "project.pillars",
        "views.get",
        "views.execute",
        "profiles.get",
        "propertyDefs.list",
        "lifecycle.get",
        "graph.of",
        "automations.list",
        "automations.runs",
        "playbooks.list",
        "surfaces.of",
        "connections.list",
        "capabilities.list",
        "playbooks.get",
        "automations.get",
        "automations.run",
        "capabilities.get",
        "space.health",
        "pod.forecasts",
        "pod.health",
        "kinds.map",
        "data.map",
        "engine.map",
        "data.kinds",
        "data.spaces",
        "graph.skeleton",
        "work.graph",
        "find.things",
        "search.records",
        "entities.recent",
        "commands.list",
        // Frame contract 39: the palette brain's reads.
        "query.understand",
        "intelligence.commands",
        "ask.answer",
        "relations.from",
        // Frame contract 61.
        "relations.types",
        // Frame contract 71.
        "relations.members",
        "events.window",
        "entities.window",
        "chat.channel",
        "chat.messages",
        "chat.members",
        "chat.mentionables",
        "chat.search",
        "sessions.room",
        // Frame contract 50: the room's doors.
        "chat.reactions",
        "chat.branches",
        "chat.pins",
        "chat.proposals",
        "chat.slashables",
        "users.me",
        "files.image",
        "sessions.outputs",
        "chat.memberCandidates",
        // Frame contract 51: the palette door.
        "palette.search",
        // Frame contract 69: where a typed line could be sent.
        "palette.route",
        // Frame contract 72: who runs the conversation it would go to.
        "sendLine.preview",
        // Frame contract 60: what a board places.
        "cellInstances.get",
        "page.read",
        // Frame contract 62: a live source.
        "source.live",
        "source.image",
        // Frame contract 66: a deck edited by hand.
        "slides.get",
        // Frame contract 67: the picture of an HTML page.
        "documents.picture",
        // Frame contract 73: a page edited by hand.
        "pageLayout.get",
        // Frame contract 75: one image of a markdown document.
        "documents.image",
        // Frame contract 83: a video or a sound, handed over.
        "files.media",
      ].sort()
    );
  });

  it("a page's own read keeps its whole params, and no other op's text grows", () => {
    const long = JSON.stringify({ ids: "x".repeat(900) });
    const asked = { documentId: "d1", op: "entities.get", params: long };
    expect(pickBridgeParams("page.read", asked)).toEqual(asked);
    // Past the cap it is dropped: the pod then refuses the read (no params).
    expect(
      pickBridgeParams("page.read", { ...asked, params: "x".repeat(4_001) })
    ).toEqual({ documentId: "d1", op: "entities.get" });
    expect(
      pickBridgeParams("page.read", { ...asked, op: "x".repeat(201) })
    ).toEqual({ documentId: "d1", params: long });
  });

  it("the count door carries the list's filters, never a page or the lens", () => {
    expect(
      pickBridgeParams("entities.count", {
        profileSlug: "task",
        statusCategories: ["done", "done"],
        statuses: "closed, won",
        createdAfter: "2026-12-01T00:00:00.000Z",
        limit: 100,
        offset: 5,
        workspaceId: "w",
        projectId: "p",
      })
    ).toEqual({
      profileSlug: "task",
      statusCategories: "done",
      statuses: "closed,won",
      createdAfter: "2026-12-01T00:00:00.000Z",
    });
  });

  it("a view read forwards the host's search and statuses (narrow, never the stored filters)", () => {
    expect(
      pickBridgeParams("views.execute", {
        id: "v1",
        search: "acme",
        statuses: ["open", "won", "open"],
        filters: [{ field: "status", operator: "eq", value: "x" }],
        limit: 20,
      })
    ).toEqual({ id: "v1", search: "acme", statuses: "open,won", limit: 20 });
    expect(
      pickBridgeParams("lifecycle.board", {
        profileSlug: "deal",
        search: "acme",
      })
    ).toEqual({ profileSlug: "deal", search: "acme" });
  });

  it("parseCellFrameViewNarrow trims the search, caps it and reads the statuses as a list", () => {
    expect(
      parseCellFrameViewNarrow({
        search: "  acme  ",
        statuses: "open, won",
        other: 1,
      })
    ).toEqual({ search: "acme", statuses: ["open", "won"] });
    expect(parseCellFrameViewNarrow({ search: "x".repeat(201) })).toBe(
      undefined
    );
    expect(parseCellFrameViewNarrow({ search: "   " })).toBe(undefined);
    expect(parseCellFrameViewNarrow({ statuses: [1] })).toBe(undefined);
    expect(parseCellFrameViewNarrow(null)).toBe(undefined);
    expect(parseCellFrameViewNarrow([])).toBe(undefined);
  });

  it("the work reads name one object by its id, and nothing else", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const spoof = { workspaceId: "w", projectId: "p", trackId: "t", limit: 5 };
    expect(pickBridgeParams("sessions.get", { id, ...spoof })).toEqual({ id });
    // One question names its session and its slot, nothing else.
    expect(
      pickBridgeParams("sessions.ask", { id, slot: "budget", ...spoof })
    ).toEqual({ id, slot: "budget" });
    expect(
      pickBridgeParams("playbook.process", {
        playbookId: id,
        id: "x",
        ...spoof,
      })
    ).toEqual({ playbookId: id });
    expect(
      pickBridgeParams("playbook.scorecard", { playbookId: id, ...spoof })
    ).toEqual({ playbookId: id });
    expect(
      pickBridgeParams("project.pillars", { id, include: "all", ...spoof })
    ).toEqual({ id });
  });

  it("project.pillars answers the three pillar fields of the project read, nothing of the row", () => {
    const unavailable = { status: "unavailable" };
    expect(
      projectPillarsAnswer({
        project: { id: "p", name: "Secret" },
        usedWorkspaces: [{ id: "w" }],
        mainGoal: null,
        pillars: [{ trackId: "t", health: "on_track" }],
        rootHealth: unavailable,
      })
    ).toEqual({
      mainGoal: null,
      pillars: [{ trackId: "t", health: "on_track" }],
      rootHealth: unavailable,
    });
  });

  it("a project read without its pillars is an error, never an empty project", () => {
    for (const answer of [
      null,
      "x",
      { project: { id: "p" } },
      { project: { id: "p" }, pillars: [], rootHealth: null },
    ]) {
      expect(() => projectPillarsAnswer(answer)).toThrow(
        "The project's pillars could not be read."
      );
    }
  });

  it("a lens page is bounded only by since; the host stamps its scope", () => {
    expect(CELL_BRIDGE_READ_OPS["lens.page"]).toEqual(["since"]);
    expect(
      pickBridgeParams("lens.page", {
        since: "2026-11-01T00:00:00.000Z",
        workspaceId: "w",
        projectId: "p",
        trackId: "t",
        sessionId: "s",
      })
    ).toEqual({ since: "2026-11-01T00:00:00.000Z" });
  });

  it("a kind's flow is bounded like the board; the host stamps its scope", () => {
    expect(CELL_BRIDGE_READ_OPS["flow.of"]).toEqual([
      "profileSlug",
      "profileSlugs",
      "trackId",
      "windowDays",
      "firstN",
      "properties",
    ]);
    expect(
      pickBridgeParams("flow.of", {
        profileSlug: "deal",
        firstN: 5,
        properties: true,
        workspaceId: "w",
        projectId: "p",
        window: { days: 400 },
        column: "won",
      })
    ).toEqual({ profileSlug: "deal", firstN: 5, properties: true });
  });

  it("a list param asks several keys in one read: forwarded as one comma-separated string of its keys", () => {
    // Rules out "a list is dropped as a non-primitive", "a nested value or a
    // key with a comma rides along", and "a long list is cut short".
    expect(
      pickBridgeParams("flow.of", {
        profileSlugs: ["deal", " task ", "deal", ""],
        firstN: 3,
      })
    ).toEqual({ profileSlugs: "deal,task", firstN: 3 });
    expect(
      pickBridgeParams("attention.needsYou", { profileSlugs: "deal,task" })
    ).toEqual({ profileSlugs: "deal,task" });
    const ids = Array.from({ length: 50 }, (_, i) => `pb-${i}`);
    expect(pickBridgeParams("playbook.process", { playbookIds: ids })).toEqual({
      playbookIds: ids.join(","),
    });
    for (const bad of [
      [...ids, "pb-50"],
      [["deal"]],
      [{ slug: "deal" }],
      ["a,b"],
      ["x".repeat(201)],
      [],
      42,
    ]) {
      expect(pickBridgeParams("flow.of", { profileSlugs: bad })).toEqual({});
    }
    // Frame contract 29: records, their neighbours and automations' runs.
    expect(pickBridgeParams("entities.get", { ids: ["e1", "e2"] })).toEqual({
      ids: "e1,e2",
    });
    expect(pickBridgeParams("graph.of", { ids: "e1,e2", limit: 5 })).toEqual({
      ids: "e1,e2",
      limit: 5,
    });
    expect(
      pickBridgeParams("automations.runs", { automationIds: ["a1", "a2"] })
    ).toEqual({ automationIds: "a1,a2" });
    // A list param only on the ops that take one.
    expect(
      pickBridgeParams("entities.list", { profileSlugs: ["deal"] })
    ).toEqual({});
    expect(CELL_BRIDGE_BATCH_MAX).toBe(50);
    expect(cellBridgeListKeys("a, b ,a")).toEqual(["a", "b"]);
    expect(cellBridgeListKeys(" , ")).toBeNull();
  });

  it("a view's rows are read one page at a time: limit and offset, never its stored filters", () => {
    expect(CELL_BRIDGE_READ_OPS["views.execute"]).toEqual([
      "id",
      "limit",
      "offset",
      "search",
      "statuses",
    ]);
    expect(
      pickBridgeParams("views.execute", {
        id: "v1",
        limit: 100,
        offset: 200,
        filters: [{ field: "status" }],
        workspaceId: "w",
        projectId: "p",
      })
    ).toEqual({ id: "v1", limit: 100, offset: 200 });
  });

  it("every host forwards a page the same way: clamped into range, a missing one left out", () => {
    expect(cellBridgeViewPage({ limit: 50, offset: 100 })).toEqual({
      limit: 50,
      offset: 100,
    });
    expect(cellBridgeViewPage({ limit: 5000, offset: 10 ** 9 })).toEqual({
      limit: CELL_BRIDGE_VIEW_PAGE_MAX,
      offset: CELL_BRIDGE_VIEW_OFFSET_MAX,
    });
    expect(cellBridgeViewPage({ limit: 0, offset: -3.7 })).toEqual({
      limit: 1,
      offset: 0,
    });
    expect(cellBridgeViewPage({ limit: "100", offset: NaN })).toEqual({});
  });

  it("a kind is read by identifier, with its fields' fill on request (a table's derived columns)", () => {
    expect(CELL_BRIDGE_READ_OPS["profiles.get"]).toEqual([
      "identifier",
      "fill",
    ]);
    expect(
      pickBridgeParams("profiles.get", {
        identifier: "deal",
        fill: true,
        workspaceId: "w",
      })
    ).toEqual({ identifier: "deal", fill: true });
  });

  it("a page in no space is refused a space's own page, and only that", () => {
    expect([...CELL_BRIDGE_SPACE_READ_OPS]).toEqual([
      "lens.page",
      "connections.list",
      "space.health",
    ]);
    expect(cellBridgeReadRefusal("lens.page", { workspaceId: null })).toBe(
      '"lens.page" reads one space, and this page is not in a space'
    );
    expect(cellBridgeReadRefusal("lens.page", { workspaceId: "w" })).toBe(null);
    expect(
      cellBridgeReadRefusal("connections.list", { workspaceId: null })
    ).toBe(
      '"connections.list" reads one space, and this page is not in a space'
    );
    for (const op of CELL_BRIDGE_READ_OP_NAMES) {
      if (CELL_BRIDGE_SPACE_READ_OPS.has(op)) continue;
      expect(cellBridgeReadRefusal(op, { workspaceId: null }), op).toBe(null);
    }
  });

  it("refuses writes, unknown ops and inherited names", () => {
    for (const op of [
      "entities.create",
      "update_entity",
      "documents.update",
      "toString",
      "__proto__",
      "",
      42,
      null,
    ]) {
      expect(isCellBridgeReadOp(op)).toBe(false);
    }
    for (const op of CELL_BRIDGE_READ_OP_NAMES)
      expect(isCellBridgeReadOp(op)).toBe(true);
  });

  it("no op lets the page choose its lens", () => {
    for (const params of Object.values(CELL_BRIDGE_READ_OPS) as ReadonlyArray<
      readonly string[]
    >) {
      expect(params).not.toContain("workspaceId");
      expect(params).not.toContain("projectId");
    }
  });

  it("pickBridgeParams keeps the op's own primitives and drops the rest", () => {
    expect(
      pickBridgeParams("entities.list", {
        profileSlug: "task",
        limit: 20,
        workspaceId: "11111111-1111-4111-8111-111111111111",
        projectId: "p",
        offset: { $gt: 1 },
        includeDescendants: true,
        sneaky: "x",
      })
    ).toEqual({ profileSlug: "task", limit: 20, includeDescendants: true });
    expect(pickBridgeParams("lifecycle.home", { workspaceId: "w" })).toEqual(
      {}
    );
    expect(pickBridgeParams("entities.get", null)).toEqual({});
    expect(pickBridgeParams("entities.get", ["id"])).toEqual({});
    expect(pickBridgeParams("entities.get", { id: "x".repeat(201) })).toEqual(
      {}
    );
    expect(pickBridgeParams("entities.list", { limit: Number.NaN })).toEqual(
      {}
    );
  });
});

describe("parseCellBridgeMessage", () => {
  it("accepts a well-formed query and mutate", () => {
    expect(
      parseCellBridgeMessage({
        type: "synap:query",
        id: "a",
        operation: "views.list",
        params: { x: 1 },
      })
    ).toEqual({
      type: "synap:query",
      id: "a",
      operation: "views.list",
      params: { x: 1 },
    });
    expect(
      parseCellBridgeMessage({
        type: "synap:mutate",
        id: "b",
        operation: "create_entity",
        payload: 1,
      })
    ).toEqual({
      type: "synap:mutate",
      id: "b",
      operation: "create_entity",
      payload: 1,
    });
  });

  it("ignores anything else", () => {
    for (const data of [
      null,
      "synap:query",
      [],
      { type: "synap:ready" },
      { type: "synap:query", operation: "views.list" },
      { type: "synap:query", id: "", operation: "views.list" },
      { type: "synap:query", id: "x".repeat(101), operation: "views.list" },
      { type: "synap:query", id: "a", operation: 7 },
      { type: "synap:query", id: "a", operation: "" },
    ]) {
      expect(parseCellBridgeMessage(data)).toBeNull();
    }
  });
});

describe("narrowHomeToSpace", () => {
  const W = "w-1";
  const home = {
    spaces: [
      { workspaceId: W, name: "A" },
      { workspaceId: "w-2", name: "B" },
    ],
    needsYou: {
      total: 7,
      truncated: true,
      podLevel: 3,
      bySpace: [
        { workspaceId: W, count: 2, truncated: false },
        { workspaceId: "w-2", count: 5, truncated: true },
      ],
    },
    podWideSecret: 1,
  };

  it("keeps only the lens space, its own count and its own cap", () => {
    expect(narrowHomeToSpace(home, W)).toEqual({
      spaces: [{ workspaceId: W, name: "A" }],
      needsYou: {
        total: 2,
        truncated: false,
        bySpace: [{ workspaceId: W, count: 2, truncated: false }],
      },
    });
  });

  it("a known split without the space is zero; no split is unknown", () => {
    expect(narrowHomeToSpace(home, "w-9")).toMatchObject({
      spaces: [],
      needsYou: { total: 0, bySpace: [] },
    });
    expect(
      narrowHomeToSpace({ spaces: [], needsYou: { total: 4 } }, W)
    ).toMatchObject({ needsYou: { total: null } });
  });

  it("with no space lens the answer passes unchanged", () => {
    expect(narrowHomeToSpace(home, null)).toBe(home);
  });
});

describe("what a space runs: lean answers (the machinery reads)", () => {
  const automationRow = {
    id: "a1",
    name: "Follow up",
    description: "Weekday follow-ups",
    status: "active",
    triggerType: "event",
    triggerConfig: {
      eventPattern: "entity.transition.completed",
      secretToken: "s3cret",
    },
    flowDefinition: {
      nodes: [
        { id: "t", type: "trigger", data: {} },
        {
          id: "r",
          type: "playbook_run",
          data: {
            playbookId: "p1",
            playbookName: "Follow up on leads",
            prompt: "private prompt",
          },
        },
      ],
      edges: [],
    },
    runCount: 27,
    successCount: 13,
    failureCount: 14,
    lastRunAt: new Date("2026-11-27T07:00:00Z"),
    nextRunAt: null,
    errorMessage: "x".repeat(400),
    workspaceId: "w1",
    createdBy: "u1",
    approvedDefinitionHash: "h",
    state: { cursor: 9 },
  };

  it("automations.list keeps what the page draws and drops the flow, the trigger's settings and the row's internals", () => {
    const { automations } = automationsListAnswer({
      automations: [automationRow],
    });
    expect(automations).toHaveLength(1);
    const a = automations[0]!;
    expect(a).toMatchObject({
      id: "a1",
      name: "Follow up",
      status: "active",
      triggerType: "event",
      trigger: { eventPattern: "entity.transition.completed" },
      steps: 2,
      runsPlaybooks: [{ playbookId: "p1", playbookName: "Follow up on leads" }],
      runs: { total: 27, succeeded: 13, failed: 14 },
      lastRunAt: "2026-11-27T07:00:00.000Z",
      workspaceId: "w1",
    });
    expect(a.errorMessage).toHaveLength(280);
    const wire = JSON.stringify(automations);
    for (const leaked of [
      "s3cret",
      "private prompt",
      "flowDefinition",
      "triggerConfig",
      "createdBy",
      "approvedDefinitionHash",
      "cursor",
    ])
      expect(wire).not.toContain(leaked);
  });

  it("a cron trigger says its schedule; a webhook or manual trigger says nothing of its settings", () => {
    const [cron, hook] = automationsListAnswer({
      automations: [
        {
          ...automationRow,
          triggerType: "cron",
          triggerConfig: {
            expression: "0 7 * * 1-5",
            timezone: "Europe/Paris",
          },
        },
        {
          ...automationRow,
          triggerType: "webhook",
          triggerConfig: { path: "/hooks/abc", secret: "k" },
        },
      ],
    }).automations;
    expect(cron!.trigger).toEqual({
      expression: "0 7 * * 1-5",
      timezone: "Europe/Paris",
    });
    expect(hook!.trigger).toEqual({});
  });

  it("an event rule whose pattern sits on the flow still says it", () => {
    const [a] = automationsListAnswer({
      automations: [
        {
          ...automationRow,
          triggerConfig: {},
          flowDefinition: {
            nodes: [],
            triggerConfig: { eventPattern: "entity.created" },
          },
        },
      ],
    }).automations;
    expect(a!.trigger).toEqual({ eventPattern: "entity.created" });
    expect(a!.steps).toBe(0);
  });

  it("automations.runs keeps status, times and the stop, never the payload or the snapshot", () => {
    const { runs } = automationRunsAnswer({
      runs: [
        {
          id: "r1",
          status: "failed",
          startedAt: "2026-11-27T07:00:00Z",
          completedAt: null,
          stopReason: "step 2 refused",
          errorMessage: "boom",
          stepsCompleted: 1,
          stepsFailed: 1,
          triggerPayload: { email: "a@b.c" },
          definitionSnapshot: { nodes: [] },
          outputSummary: "secret summary",
        },
      ],
    });
    expect(runs[0]).toMatchObject({
      id: "r1",
      status: "failed",
      stopReason: "step 2 refused",
      stepsCompleted: 1,
      stepsFailed: 1,
    });
    const wire = JSON.stringify(runs);
    for (const leaked of ["a@b.c", "definitionSnapshot", "secret summary"])
      expect(wire).not.toContain(leaked);
  });

  it("playbooks.list keeps the playbook's identity and shape, not its goal template or tools", () => {
    const { playbooks, nextCursor } = playbooksListAnswer({
      playbooks: [
        {
          id: "p1",
          name: "Qualify a lead",
          status: "active",
          scope: "session",
          subjectProfile: "lead",
          stages: [{ key: "a" }, { key: "b" }],
          workspaceId: "w1",
          goalTemplate: "secret goal {lead}",
          tools: ["exa"],
          guidance: "g",
        },
      ],
      nextCursor: "c2",
    });
    expect(playbooks[0]).toMatchObject({
      id: "p1",
      name: "Qualify a lead",
      subjectProfile: "lead",
      stages: 2,
      workspaceId: "w1",
    });
    expect(nextCursor).toBe("c2");
    expect(JSON.stringify(playbooks)).not.toContain("secret goal");
  });

  it("playbooks.list names the kinds a playbook declares it makes: its own slots, then each stage's, once each", () => {
    const { playbooks } = playbooksListAnswer({
      playbooks: [
        {
          id: "p1",
          name: "Publish a post",
          expectedOutputs: [
            { kind: "post", label: "The post" },
            { label: "no kind: names none" },
          ],
          stages: [
            { key: "draft", expectedOutputs: [{ kind: "document" }] },
            { key: "review" },
            {
              key: "ship",
              expectedOutputs: [{ kind: "post" }, { kind: "image" }],
            },
          ],
        },
        { id: "p2", name: "Declares nothing", stages: [{ key: "a" }] },
        { id: "p3", name: "Not lists", expectedOutputs: "x", stages: 3 },
      ],
      nextCursor: null,
    });
    expect(playbooks.map((p) => p.outputKinds)).toEqual([
      ["post", "document", "image"],
      [],
      [],
    ]);
  });

  it("surfaces.of keeps each surface and the stores that failed, without an address", () => {
    const answer = surfacesOfAnswer({
      rows: [
        {
          id: "v1",
          body: "bento",
          relation: "home",
          anchor: { kind: "workspace", id: "w1" },
          title: "Home",
          openUrl: "https://pod.example/open/v1",
          readOnly: false,
          source: "views",
        },
      ],
      unavailable: [{ source: "shares", error: "refused" }],
    });
    expect(answer.rows[0]).toMatchObject({
      id: "v1",
      body: "bento",
      relation: "home",
      anchor: { kind: "workspace", id: "w1" },
      title: "Home",
      readOnly: false,
    });
    expect(answer.unavailable).toEqual([
      { source: "shares", error: "refused" },
    ]);
    expect(JSON.stringify(answer)).not.toContain("pod.example");
    expect(answer).not.toHaveProperty("homeHidden");
  });

  it("surfaces.of says a Home is set that the reader cannot open, never no Home", () => {
    expect(
      surfacesOfAnswer({ rows: [], unavailable: [], homeHidden: true })
    ).toEqual({ rows: [], unavailable: [], homeHidden: true });
  });

  it("an answer without its list was not that read: it throws, never an empty space", () => {
    expect(() => automationsListAnswer({})).toThrow();
    expect(() => automationRunsAnswer(null)).toThrow();
    expect(() => playbooksListAnswer({ items: [] })).toThrow();
    expect(() => surfacesOfAnswer({ rows: "x" })).toThrow();
  });

  it("the new reads carry only their own params: never a lens", () => {
    const spoof = { workspaceId: "w", projectId: "p" };
    expect(
      pickBridgeParams("automations.list", {
        status: "active",
        limit: 5,
        ...spoof,
      })
    ).toEqual({ status: "active", limit: 5 });
    expect(
      pickBridgeParams("automations.runs", { automationId: "a1", ...spoof })
    ).toEqual({ automationId: "a1" });
    expect(
      pickBridgeParams("playbooks.list", { cursor: "c", ...spoof })
    ).toEqual({ cursor: "c" });
    expect(
      pickBridgeParams("surfaces.of", { kind: "workspace", id: "w1", ...spoof })
    ).toEqual({ kind: "workspace", id: "w1" });
  });
});

describe("one object of the machinery: lean answers (the per-object engine reads)", () => {
  it("each op names one object by its id, nothing else", () => {
    const spoof = { workspaceId: "w", projectId: "p", limit: 5 };
    for (const op of [
      "playbooks.get",
      "automations.get",
      "automations.run",
      "capabilities.get",
    ] as const)
      expect(pickBridgeParams(op, { id: "x", ...spoof })).toEqual({ id: "x" });
  });

  it("none of them reads across a project's spaces: they are reads of one object by its id", () => {
    for (const op of [
      "playbooks.get",
      "automations.get",
      "automations.run",
      "capabilities.get",
    ] as const)
      expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has(op)).toBe(false);
  });

  it("an answer that was not its read throws, never an empty object", () => {
    expect(() => playbookGetAnswer({})).toThrow();
    expect(() => automationGetAnswer({}, [])).toThrow();
    expect(() => automationRunAnswer({ run: {} })).toThrow();
    expect(() => capabilityGetAnswer({ capability: {} })).toThrow();
  });

  it("a run (sessions.get, contract 43) keeps its lean read and carries its process, or says it could not read it", () => {
    const lean = {
      continuation: { session: { id: "s1", currentStage: "draft" } },
      outcomes: { status: "ok" },
      cost: null,
    };
    const stage = { key: "draft", name: "Draft", tools: ["t"], goal: "g" };
    const read = sessionGetAnswer(lean, { playbookId: "pb", stages: [stage] });
    expect(read.continuation).toBe(lean.continuation);
    expect(read.process).toMatchObject({ status: "ok", playbookId: "pb" });
    expect(read.process.status === "ok" && read.process.stages).toEqual(
      playbookGetAnswer({ id: "pb", name: "P", stages: [stage] }).stages
    );
    expect(sessionGetAnswer(lean, null).process.status).toBe("unavailable");
    expect(() => sessionGetAnswer({ outcomes: {} }, null)).toThrow();
  });

  it("a condition keeps its field and operator and drops its value, and a step keeps only labels", () => {
    const answer = automationGetAnswer(
      {
        id: "a",
        name: "A",
        flowDefinition: {
          nodes: [
            {
              id: "c",
              type: "condition",
              data: {
                conditions: [
                  { field: "amount", operator: "gt", value: "SECRET-VALUE" },
                  "amount > SECRET-EXPR",
                ],
                commandTitle: "Title",
                apiKey: "SECRET-KEY",
                config: { token: "SECRET-TOKEN" },
              },
            },
          ],
          edges: [],
        },
      },
      []
    );
    expect(answer.flowDefinition.nodes[0]!.data).toEqual({
      commandTitle: "Title",
      conditions: [{ field: "amount", operator: "gt" }],
    });
    expect(JSON.stringify(answer)).not.toContain("SECRET");
  });

  it("playbooks.get keeps who runs a step in its declared names and drops anything else", () => {
    const answer = playbookGetAnswer({
      id: "p",
      name: "P",
      runner: [
        "self",
        { engine: "claude-code", computer: "mac", key: "SECRET" },
      ],
      subjectProfile: {
        activators: [{ on: "manual", webhookSecret: "SECRET" }],
      },
      stages: [
        {
          key: "s",
          name: "S",
          gate: { proposalType: "deploy" },
          onApproved: "done",
        },
      ],
    });
    expect(answer.runner).toEqual([
      "self",
      { engine: "claude-code", computer: "mac" },
    ]);
    expect(answer.activators).toHaveLength(1);
    expect(answer.activators[0]).toMatchObject({ on: "manual", only: null });
    expect(answer.stages[0]).toMatchObject({
      gate: { kind: "awaits", proposalType: "deploy" },
      onApproved: "done",
    });
    expect(JSON.stringify(answer)).not.toContain("SECRET");
  });

  it("automations.get cuts a flow past the step ceiling and says so, and drops the edges of a cut step", () => {
    const nodes = Array.from(
      { length: AUTOMATION_FRAME_MAX_NODES + 3 },
      (_, i) => ({ id: `n${i}`, type: "command", data: { prompt: "p" } })
    );
    const last = nodes[nodes.length - 1]!.id;
    const answer = automationGetAnswer(
      {
        id: "a",
        name: "A",
        flowDefinition: {
          nodes,
          edges: [
            { id: "ok", source: "n0", target: "n1" },
            { id: "cut", source: "n0", target: last },
          ],
        },
      },
      []
    );
    expect(answer.flowDefinition.nodes).toHaveLength(
      AUTOMATION_FRAME_MAX_NODES
    );
    expect(answer.flowDefinition.edges.map((e) => e.id)).toEqual(["ok"]);
    expect(answer.flowCut).toBe(true);
    expect(JSON.stringify(answer)).not.toContain('"prompt"');
  });
});

describe("what a space connects to: lean answers (the outside layer)", () => {
  const fulfilled = (value: unknown): PromiseSettledResult<unknown> => ({
    status: "fulfilled",
    value,
  });
  const rejected = (message: string): PromiseSettledResult<unknown> => ({
    status: "rejected",
    reason: new Error(message),
  });
  const WORKSPACE = {
    id: "w1",
    name: "Marketing",
    settings: {
      sourceRoles: { comms: "consumer", brand: "provider" },
      defaultSources: {
        comms: { workspaceId: "w2", label: "Comms", capability: "secret" },
      },
      aiGovernance: { mode: "strict" },
    },
    usedByProjectIds: ["p1", 42],
    role: "owner",
  };
  const WEBHOOK = {
    id: "h1",
    name: "Slack relay",
    url: "https://hooks.example.test/T000/secret-path",
    secret: "whsec_abc",
    eventTypes: ["entities.created", 7],
    active: true,
    lastTriggeredAt: new Date("2026-11-30T10:00:00Z"),
    userId: "u1",
    retryConfig: { maxRetries: 3 },
  };

  it("connections.list keeps the space's data edges, its projects and its webhooks without address or secret", () => {
    const answer = connectionsListAnswer({
      workspace: fulfilled(WORKSPACE),
      webhooks: fulfilled([WEBHOOK]),
    });
    expect(answer).toEqual({
      sources: [
        {
          domain: "brand",
          role: "provider",
          sourceWorkspaceId: null,
          label: null,
        },
        {
          domain: "comms",
          role: "consumer",
          sourceWorkspaceId: "w2",
          label: "Comms",
        },
      ],
      usedByProjectIds: ["p1"],
      webhooks: [
        {
          id: "h1",
          name: "Slack relay",
          eventTypes: ["entities.created"],
          active: true,
          lastTriggeredAt: "2026-11-30T10:00:00.000Z",
        },
      ],
      unavailable: [],
    });
    const text = JSON.stringify(answer);
    for (const leak of ["hooks.example.test", "whsec_abc", "strict", "u1"]) {
      expect(text).not.toContain(leak);
    }
  });

  it("a part that failed is named, never an empty list; both failed is an error", () => {
    const answer = connectionsListAnswer({
      workspace: fulfilled(WORKSPACE),
      webhooks: rejected("FORBIDDEN: not a member"),
    });
    expect(answer.webhooks).toEqual([]);
    expect(answer.unavailable).toEqual([
      { part: "webhooks", error: "FORBIDDEN: not a member" },
    ]);
    expect(answer.sources).toHaveLength(2);
    expect(() =>
      connectionsListAnswer({
        workspace: rejected("down"),
        webhooks: rejected("down"),
      })
    ).toThrow(/could not be read/);
  });

  it("capabilities.list keeps each integration's name and connected state, never its verbs or settings", () => {
    const answer = capabilitiesListAnswer({
      integrations: [
        {
          id: "t1",
          name: "google",
          kind: "tool",
          description: "Mail and calendar",
          enabled: true,
          governance: "auto",
          containerId: "c1",
          containerName: "Google pack",
          connection: { required: true, connected: false, provider: "google" },
          verbs: [{ id: "gmail_send" }, { id: "calendar_list" }],
          blocked: { kind: "connect", url: "https://pod/x" },
        },
        { id: "t2", name: "http", kind: "tool", enabled: false, verbs: [] },
      ],
      skills: [
        {
          id: "s1",
          name: "summarize",
          description: null,
          enabled: true,
          reach: { hosts: ["api.example.test"] },
        },
      ],
      commands: [{ id: "k1" }],
      builtins: [{ id: "b1" }, { id: "b2" }],
      excluded: { teachingDocs: 3 },
      lens: { workspaceId: "w1" },
    });
    expect(answer).toEqual({
      integrations: [
        {
          id: "t1",
          name: "google",
          kind: "tool",
          description: "Mail and calendar",
          enabled: true,
          connected: false,
          provider: "google",
          verbs: 2,
          containerName: "Google pack",
        },
        {
          id: "t2",
          name: "http",
          kind: "tool",
          description: null,
          enabled: false,
          connected: null,
          provider: null,
          verbs: 0,
          containerName: null,
        },
      ],
      skills: [
        { id: "s1", name: "summarize", description: null, enabled: true },
      ],
      builtins: 2,
      commands: 1,
    });
    const text = JSON.stringify(answer);
    for (const leak of ["gmail_send", "https://pod/x", "api.example.test"]) {
      expect(text).not.toContain(leak);
    }
    expect(() => capabilitiesListAnswer({ integrations: [] })).toThrow();
  });

  it("the outside reads carry no lens; a project reads its spaces only for what one space holds", () => {
    expect(
      pickBridgeParams("connections.list", { workspaceId: "w", projectId: "p" })
    ).toEqual({});
    expect(
      pickBridgeParams("capabilities.list", {
        limit: 10,
        workspaceId: "w",
        projectId: "p",
      })
    ).toEqual({ limit: 10 });
    for (const op of CELL_BRIDGE_PROJECT_SPACE_OPS) {
      expect(isCellBridgeReadOp(op), op).toBe(true);
    }
    for (const op of [
      "entities.get",
      "documents.get",
      "lens.page",
      "profiles.list",
      // By id, in the space that holds the playbook, whatever the lens.
      "playbook.process",
    ] as const) {
      expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has(op), op).toBe(false);
    }
    // A map of a project asks each kind's flow AND what waits on the person
    // in every space (frame contract 8): never the host's space alone.
    for (const op of ["flow.of", "attention.needsYou"] as const) {
      expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has(op), op).toBe(true);
    }
    // A map of a project judges each space the server's way (frame contract
    // 10): its health is read per space, never the host's space alone.
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("space.health")).toBe(true);
    expect(
      pickBridgeParams("space.health", { workspaceId: "w", projectId: "p" })
    ).toEqual({});
  });

  it("space.health keeps each finding's key, tier, sentence, evidence and fix, and nothing of the ignore store's problems", () => {
    const answer = spaceHealthAnswer({
      workspaceId: "w1",
      name: "Builder",
      derivedAt: "2026-12-03T10:00:00.000Z",
      contractDerivedAt: "2026-12-03T09:59:00.000Z",
      tiers: { error: 1, warn: 0, info: 0 },
      ignoredTiers: { error: 0, warn: 1, info: 0 },
      checks: [
        {
          id: "playbook-undeclared-status",
          status: "findings",
          notes: [],
          total: 1,
          findings: [
            {
              key: "playbook-undeclared-status:p1:t",
              tier: "error",
              what: 'Stage "Triage" moves a finding to "shipped".',
              evidence: [
                {
                  kind: "playbook",
                  id: "p1",
                  name: "Weekly triage",
                  updatedAt: "2026-12-01T00:00:00.000Z",
                },
              ],
              evidenceTotal: 1,
              fix: "Declare shipped, or name a declared status.",
              recent: true,
            },
          ],
        },
        {
          id: "items-stuck",
          status: "unavailable",
          reason: "the flow read failed",
          notes: [],
          findings: [],
          total: 0,
        },
      ],
      ignored: [
        {
          key: "always-on-skills",
          check: "always-on-skills",
          tier: "warn",
          what: "Two skills are always on.",
          reason: "on purpose",
        },
      ],
      ignoredTotal: 1,
      unjudged: { missing: 3, cannot_tell: 1 },
      ignoreProblems: [
        "an ignore on no-such:finding matches no current finding",
      ],
      changes: { since: "x", recentFindings: 1, note: "y" },
    });
    expect(answer).toEqual({
      workspaceId: "w1",
      name: "Builder",
      derivedAt: "2026-12-03T10:00:00.000Z",
      tiers: { error: 1, warn: 0, info: 0 },
      ignoredTiers: { error: 0, warn: 1, info: 0 },
      checks: [
        {
          id: "playbook-undeclared-status",
          status: "findings",
          reason: null,
          notes: [],
          total: 1,
          findings: [
            {
              key: "playbook-undeclared-status:p1:t",
              tier: "error",
              what: 'Stage "Triage" moves a finding to "shipped".',
              evidence: [
                {
                  kind: "playbook",
                  id: "p1",
                  name: "Weekly triage",
                  note: null,
                },
              ],
              evidenceTotal: 1,
              fix: "Declare shipped, or name a declared status.",
              recent: true,
            },
          ],
        },
        {
          id: "items-stuck",
          status: "unavailable",
          reason: "the flow read failed",
          notes: [],
          findings: [],
          total: 0,
        },
      ],
      ignored: [
        {
          key: "always-on-skills",
          check: "always-on-skills",
          tier: "warn",
          what: "Two skills are always on.",
          reason: "on purpose",
        },
      ],
      ignoredTotal: 1,
      unjudged: { missing: 3, cannot_tell: 1 },
      shed: false,
    });
    expect(JSON.stringify(answer)).not.toContain("no-such:finding");
    // A pod older than `unjudged` does not say: left out, never "0 not judged".
    expect(spaceHealthAnswer({ checks: [] })).not.toHaveProperty("unjudged");
    // Not a health read: an error, never "no issues".
    expect(() => spaceHealthAnswer({ tiers: { error: 0 } })).toThrow(
      /could not be read/
    );
    expect(() => spaceHealthAnswer(null)).toThrow(/could not be read/);
  });
});

describe("what the pod forecasts (frame contract 14)", () => {
  it("pod.forecasts carries no param and reads no space: a pod-wide read", () => {
    expect(CELL_BRIDGE_READ_OPS["pod.forecasts"]).toEqual([]);
    expect(CELL_BRIDGE_SPACE_READ_OPS.has("pod.forecasts")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("pod.forecasts")).toBe(false);
    expect(
      pickBridgeParams("pod.forecasts", { workspaceId: "w", subject: "x" })
    ).toEqual({});
  });

  it("keeps each forecast's value, limit, growth, days left and history, and nothing else", () => {
    const answer = podForecastsAnswer({
      sampledAt: "2026-12-07T10:00:00.000Z",
      hostState: "fresh",
      minHistoryDays: 3,
      hostPath: "/opt/synap/deploy",
      forecasts: [
        {
          subject: "disk:data",
          label: "data",
          level: "warning",
          since: "2026-12-06T08:00:00.000Z",
          value: 62e9,
          limit: 80e9,
          free: 18e9,
          percent: 77.5,
          growthPerDay: 85e7,
          daysLeft: 21,
          historyDays: 13.5,
          gap: null,
          path: "/var/lib/docker",
          history: [
            { at: "2026-11-24T10:00:00.000Z", value: 50e9, host: "x" },
            { at: "bad", value: "1" },
            { at: "2026-12-07T10:00:00.000Z", value: 62e9 },
          ],
          events: [
            { at: "2026-12-05T10:00:00.000Z", change: -22e9, why: "x" },
            { at: "2026-12-05T16:00:00.000Z", change: 0 },
            { at: "bad", change: 5e9 },
          ],
        },
      ],
    });
    expect(answer).toEqual({
      sampledAt: "2026-12-07T10:00:00.000Z",
      hostState: "fresh",
      minHistoryDays: 3,
      forecasts: [
        {
          subject: "disk:data",
          kind: "disk",
          label: "data",
          unit: "bytes",
          level: "warning",
          since: "2026-12-06T08:00:00.000Z",
          value: 62e9,
          limit: 80e9,
          free: 18e9,
          percent: 77.5,
          growthPerDay: 85e7,
          daysLeft: 21,
          historyDays: 13.5,
          gap: null,
          history: [
            { at: "2026-11-24T10:00:00.000Z", value: 50e9 },
            { at: "2026-12-07T10:00:00.000Z", value: 62e9 },
          ],
          events: [{ at: "2026-12-05T10:00:00.000Z", change: -22e9 }],
        },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain("/var/lib/docker");
    expect(JSON.stringify(answer)).not.toContain("/opt/synap");
  });

  it("names an unknown level unavailable and an unknown gap none, and caps the history", () => {
    const history = Array.from(
      { length: POD_FORECAST_MAX_POINTS + 10 },
      (_, i) => ({
        at: new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString(),
        value: i,
      })
    );
    const [f] = podForecastsAnswer({
      hostState: "weird",
      forecasts: [
        { subject: "disk:docker", level: "fine", gap: "maybe", history },
      ],
    }).forecasts;
    expect(f.level).toBe("unavailable");
    expect(f.gap).toBeNull();
    expect(f.history).toHaveLength(POD_FORECAST_MAX_POINTS);
    expect(f.history[f.history.length - 1].value).toBe(
      POD_FORECAST_MAX_POINTS + 9
    );
  });

  it("is an error, never an empty forecast, when the answer is not a forecasts read", () => {
    expect(() => podForecastsAnswer({ hostState: "fresh" })).toThrow(
      /could not be read/
    );
    expect(() => podForecastsAnswer(null)).toThrow(/could not be read/);
  });
});

describe("the pod's health by section (frame contract 28)", () => {
  it("pod.health carries only `section` and reads no space: a pod-wide read", () => {
    expect(CELL_BRIDGE_READ_OPS["pod.health"]).toEqual(["section"]);
    expect(CELL_BRIDGE_SPACE_READ_OPS.has("pod.health")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("pod.health")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["pod.health"]).toBe("unaffected");
    expect(
      pickBridgeParams("pod.health", {
        workspaceId: "w",
        section: "work",
        userId: "x",
      })
    ).toEqual({ section: "work" });
  });

  it("the index keeps each section's key and name, and nothing else", () => {
    expect(
      podHealthAnswer({
        kind: "index",
        sections: [
          { key: "work", name: "Work", secret: 1 },
          { key: "reactions", name: "Reactions and automations" },
          { name: "no key" },
        ],
        extra: "dropped",
      })
    ).toEqual({
      kind: "index",
      sections: [
        { key: "work", name: "Work" },
        { key: "reactions", name: "Reactions and automations" },
      ],
    });
  });

  const day = (i: number) => `2026-11-${String(i + 1).padStart(2, "0")}`;
  const days = (n: number) => Array.from({ length: n }, (_, i) => day(i));

  it("a section keeps its mark, measured count and trend; drops unknown fields; caps the sample at 10 and the trends at 14", () => {
    const sample = Array.from({ length: 13 }, (_, i) => ({
      kind: i === 0 ? "automation" : "session",
      id: `id-${i}`,
      label: `Thing ${i}`,
      note: null,
      sql: "dropped",
    }));
    const answer = podHealthAnswer({
      kind: "section",
      status: "ok",
      section: "work",
      name: "Work",
      mark: "attention",
      reason: "Two sessions are stuck.",
      checkedAt: "2026-12-09T10:00:00.000Z",
      source: "stored",
      measured: 1,
      trend: days(20).map((day) => ({ day, mark: "ok", hidden: true })),
      internal: "dropped",
      metrics: [
        {
          key: "work.stuck",
          label: "Stuck sessions",
          unit: "count",
          windowDays: 7,
          value: 2,
          exact: false,
          mark: "attention",
          reason: "Two are stuck.",
          at: "2026-12-09T10:00:00.000Z",
          breakdown: { review: 2, bad: "x" },
          sample,
          trend: days(20).map((day) => ({ day, value: 1, mark: "ok" })),
          query: "dropped",
        },
      ],
    });
    if (answer.kind !== "section" || answer.status !== "ok")
      throw new Error("expected a read section");
    expect(Object.keys(answer).sort()).toEqual(
      [
        "kind",
        "status",
        "section",
        "name",
        "mark",
        "reason",
        "checkedAt",
        "source",
        "measured",
        "trend",
        "metrics",
      ].sort()
    );
    expect(answer.measured).toBe(1);
    expect(answer.trend).toHaveLength(POD_HEALTH_TREND_DAYS);
    expect(answer.trend[answer.trend.length - 1]).toEqual({
      day: "2026-11-20",
      mark: "ok",
    });
    const [m] = answer.metrics;
    expect(m.exact).toBe(false);
    expect(m.error).toBeNull();
    expect(m.numerator).toBeNull();
    expect(m.breakdown).toEqual({ review: 2 });
    expect(m.sample).toHaveLength(POD_HEALTH_MAX_SAMPLE);
    expect(m.sample[0]).toEqual({
      kind: "automation",
      id: "id-0",
      label: "Thing 0",
      note: null,
    });
    expect(m.trend).toHaveLength(POD_HEALTH_TREND_DAYS);
    expect(m.trend[0].day).toBe("2026-11-07");
    expect("query" in m).toBe(false);
  });

  it("an unknown mark is worth a look, never all good; a day with no reading stays null", () => {
    const answer = podHealthAnswer({
      kind: "section",
      status: "ok",
      section: "work",
      mark: "great",
      trend: [
        { day: "2026-12-01", mark: null },
        { day: "2026-12-02", mark: "fine" },
      ],
      metrics: [{ key: "work.x", mark: "fine", value: "3" }],
    });
    if (answer.kind !== "section" || answer.status !== "ok")
      throw new Error("expected a read section");
    expect(answer.mark).toBe("attention");
    expect(answer.name).toBe("work");
    expect(answer.measured).toBe(0);
    expect(answer.trend.map((d) => d.mark)).toEqual([null, "attention"]);
    expect(answer.metrics[0].mark).toBe("attention");
    expect(answer.metrics[0].value).toBeNull();
  });

  it("a withheld section says why, with no metrics, never all good", () => {
    expect(
      podHealthAnswer({
        kind: "section",
        status: "withheld",
        section: "reactions",
        name: "Reactions and automations",
        reason: "This key has an access limit.",
        allowed: [],
        metrics: [{ key: "leak" }],
      })
    ).toEqual({
      kind: "section",
      status: "withheld",
      section: "reactions",
      name: "Reactions and automations",
      reason: "This key has an access limit.",
    });
  });

  it("is an error, never all good, when the answer is not a health read", () => {
    expect(() => podHealthAnswer({ kind: "index" })).toThrow(
      /could not be read/
    );
    expect(() =>
      podHealthAnswer({ kind: "section", status: "ok", section: "work" })
    ).toThrow(/could not be read/);
    expect(() => podHealthAnswer({ status: "ok", metrics: [] })).toThrow(
      /could not be read/
    );
    expect(() => podHealthAnswer(null)).toThrow(/could not be read/);
  });
});
