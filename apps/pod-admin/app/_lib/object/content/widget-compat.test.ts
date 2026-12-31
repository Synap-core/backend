import { describe, expect, it, vi } from "vitest";
import { wrapHtmlForFrame } from "@synap-core/types/cell-bridge";
import {
  PREVIEW_SAMPLE_ENTITY,
  usesWidgetHost,
  widgetCompatBlock,
  withWidgetCompat,
  type WidgetContext,
} from "./widget-compat";

const CARD = `<!DOCTYPE html><html><head><style>.card{color:var(--synap-foreground)}</style></head><body><div id="root">Loading…</div><script>
SynapWidget.onInit(async function (init) {
  var id = init.context && init.context.entityId;
  if (!id) { document.title = "no entity"; return; }
  var res = await SynapWidget.query('entities.get', { id: id });
  document.title = res.title;
});</script></body></html>`;

/** Run the compat script the way the frame does: a window with the bridge's `synap`. */
function runInFrame(
  sample: boolean,
  context?: WidgetContext,
  answer: unknown = { from: "bridge" }
) {
  const block = widgetCompatBlock({ sample, context });
  const source = /<script>([\s\S]*)<\/script>/.exec(block)![1]!;
  const win: Record<string, unknown> = {
    synap: { query: vi.fn(async () => answer), mutate: vi.fn() },
    parent: { postMessage: vi.fn() },
  };
  new Function("window", source)(win);
  return win as {
    SynapWidget: {
      onInit: (fn: (init: unknown, ctx: unknown) => void) => void;
      query: (op: string, params?: unknown) => Promise<unknown>;
      navigate: (t: unknown) => void;
    };
    synap: { query: ReturnType<typeof vi.fn> };
    parent: { postMessage: ReturnType<typeof vi.fn> };
  };
}

describe("the widget host a stored card calls", () => {
  it("is defined, so a card's first line no longer throws", async () => {
    const win = runInFrame(false);
    expect(typeof win.SynapWidget.onInit).toBe("function");
    expect(() =>
      win.SynapWidget.navigate({ type: "entity", id: "x" })
    ).not.toThrow();
  });

  it("asks the host for a web address, and for nothing else", () => {
    const win = runInFrame(false);
    const target = { type: "url", url: "https://example.com/a" };
    win.SynapWidget.navigate(target);
    win.SynapWidget.navigate({ type: "entity", id: "x" });
    expect(win.parent.postMessage.mock.calls).toEqual([
      [
        {
          type: "synap:navigate",
          href: "https://example.com/a",
          newTab: true,
          target,
        },
        "*",
      ],
    ]);
  });

  it("calls the card's init, once, with the context the card reads", async () => {
    const win = runInFrame(true);
    const seen: unknown[] = [];
    win.SynapWidget.onInit((init, ctx) => seen.push([init, ctx]));
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toHaveLength(1);
    const [init, ctx] = seen[0] as [
      { context: { entityId?: string } },
      unknown,
    ];
    expect(init.context.entityId).toBe(PREVIEW_SAMPLE_ENTITY.id);
    expect(ctx).toBe(init.context);
  });

  it("a preview answers entities.get from the sample and asks the bridge for nothing", async () => {
    const win = runInFrame(true);
    const got = (await win.SynapWidget.query("entities.get", {
      id: "any",
    })) as {
      title: string;
    };
    expect(got.title).toBe(PREVIEW_SAMPLE_ENTITY.title);
    expect(win.synap.query).not.toHaveBeenCalled();
  });

  it("a stored page (no sample) reads through the bridge and is given no entity", async () => {
    const win = runInFrame(false);
    const seen: Array<{ context: { entityId?: string } }> = [];
    win.SynapWidget.onInit((init) => seen.push(init as never));
    await Promise.resolve();
    await Promise.resolve();
    expect(seen[0]!.context.entityId).toBeUndefined();
    expect(await win.SynapWidget.query("entities.get", { id: "e1" })).toEqual({
      from: "bridge",
    });
    expect(win.synap.query).toHaveBeenCalledWith("entities.get", { id: "e1" });
  });
});

describe("a card on a record is handed THAT record (founder dogfood, 7 Dec 2026)", () => {
  const RECORD = "9d0c0f4e-6a51-4c43-9d3b-0d1b6f0f2a11";
  const initOf = async (win: ReturnType<typeof runInFrame>) => {
    const seen: Array<{
      context: { entityId?: string; workspaceId?: string };
    }> = [];
    win.SynapWidget.onInit((init) => seen.push(init as never));
    await Promise.resolve();
    await Promise.resolve();
    return seen[0]!.context;
  };

  it("onInit's context names the record and its space; the card's read goes to the bridge", async () => {
    const win = runInFrame(false, { entityId: RECORD, workspaceId: "ws-9" });
    const context = await initOf(win);
    expect(context.entityId).toBe(RECORD);
    expect(context.workspaceId).toBe("ws-9");
    await win.SynapWidget.query("entities.get", { id: context.entityId });
    expect(win.synap.query).toHaveBeenCalledWith("entities.get", {
      id: RECORD,
    });
  });

  it("a preview keeps its sample person, whatever context it is handed", async () => {
    const win = runInFrame(true, { entityId: RECORD, workspaceId: "ws-9" });
    const context = await initOf(win);
    expect(context.entityId).toBe(PREVIEW_SAMPLE_ENTITY.id);
    expect(context.workspaceId).toBe("");
  });

  it("an id can never close the script that carries it", () => {
    const block = widgetCompatBlock({
      sample: false,
      context: { entityId: "</script><script>alert(1)" },
    });
    expect(block.match(/<\/script/gi)).toHaveLength(1);
  });
});

describe("a card reads the record itself from entities.get (founder dogfood, 8 Dec 2026)", () => {
  // The frame read door answers `entities.get` as the procedure does: the
  // record under `entity`, beside its profile and facets (Morrow, live pod).
  const MORROW = {
    id: "26f6b435-d39b-438d-ba72-b60a3b1db8f8",
    title: "Morrow",
    properties: { website: "https://morrow.example" },
  };
  const DOOR_ANSWER = {
    entity: MORROW,
    profile: { slug: "company" },
    facets: [],
    externalLinks: [],
  };

  it("hands the card the record, so it draws Morrow, not 'Unnamed company'", async () => {
    const win = runInFrame(false, { entityId: MORROW.id }, DOOR_ANSWER);
    const res = (await win.SynapWidget.query("entities.get", {
      id: MORROW.id,
    })) as typeof MORROW;
    expect(res.title).toBe("Morrow");
    expect(res.properties.website).toBe("https://morrow.example");
    expect(win.synap.query).toHaveBeenCalledWith("entities.get", {
      id: MORROW.id,
    });
  });

  it("leaves every other op as the door answers it", async () => {
    const list = { entities: [MORROW], entity: MORROW };
    const win = runInFrame(false, undefined, list);
    expect(
      await win.SynapWidget.query("entities.list", { profileSlug: "company" })
    ).toBe(list);
  });

  it("an answer with no entity object stays as it came (a refusal, a bare record)", async () => {
    for (const answer of [
      null,
      { error: "refused" },
      { entity: "x" },
      MORROW,
    ]) {
      const win = runInFrame(false, undefined, answer);
      expect(await win.SynapWidget.query("entities.get", { id: "e" })).toBe(
        answer
      );
    }
  });
});

describe("withWidgetCompat — where the block goes", () => {
  it("leaves a page that does not use the widget host byte-for-byte alone", () => {
    const page = "<!doctype html><html><body><h1>Report</h1></body></html>";
    expect(usesWidgetHost(page)).toBe(false);
    expect(withWidgetCompat(page, { sample: true })).toBe(page);
  });

  it("keeps the doctype first, then the policy, the SDK, the compat block, the page", () => {
    const srcdoc = wrapHtmlForFrame(withWidgetCompat(CARD, { sample: true }), {
      links: true,
    });
    const at = (needle: string) => srcdoc.indexOf(needle);
    expect(srcdoc.startsWith("<!DOCTYPE html>")).toBe(true);
    const order = [
      at("Content-Security-Policy"),
      at("synap-cell-bridge/1"),
      at("window.SynapWidget ="),
      at("SynapWidget.onInit(async"),
    ];
    expect(order.every((n) => n > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("defines the five tokens the cards draw with, in the frame, when the host hands in no tokens of its own", () => {
    const srcdoc = wrapHtmlForFrame(withWidgetCompat(CARD, { sample: false }), {
      links: true,
    });
    for (const token of [
      "--synap-foreground",
      "--synap-background",
      "--synap-border",
      "--synap-primary",
      "--synap-primary-foreground",
    ]) {
      expect(srcdoc).toContain(`${token}:`);
    }
  });

  it("writes no light colour when the card wears the host's theme (the console's tokens are handed in)", () => {
    const themed = widgetCompatBlock({ sample: false, themed: true });
    // Not one colour of its own: the console's tokens, in the reader's theme, stand.
    expect(themed).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(themed).not.toMatch(/rgba?\(/);
    for (const token of [
      "--synap-foreground:",
      "--synap-background:",
      "--synap-border:",
      "--synap-primary:",
    ]) {
      expect(themed).not.toContain(token);
    }
    // The one name the widget host gave cards that no token layer declares
    // points at the token that means it.
    expect(themed).toContain(
      "--synap-primary-foreground:var(--synap-primary-button-text)"
    );
    // The bridge part is the same either way.
    const script = (b: string) => /<script>[\s\S]*<\/script>/.exec(b)![0];
    expect(script(themed)).toBe(script(widgetCompatBlock({ sample: false })));
  });

  it("a themed card in the frame: the console's dark tokens, then the themed base, and no white after them", () => {
    const DARK = ":root{--synap-background:#26211c;--synap-color:#f4ecdc}";
    const srcdoc = wrapHtmlForFrame(
      withWidgetCompat(CARD, { sample: false, themed: true }),
      { links: true, tokens: DARK }
    );
    expect(srcdoc).toContain("<style data-synap-base>");
    expect(srcdoc).not.toContain("#ffffff");
    expect(srcdoc).not.toContain("--synap-background:#fff");
  });

  it("can never close its own script from inside", () => {
    const block = widgetCompatBlock({ sample: true });
    expect(block.match(/<\/script/gi)).toHaveLength(1);
  });
});
