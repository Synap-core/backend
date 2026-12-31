/**
 * `window.synap.onInit` (`SYNAP_WIDGET_SDK`, `frame-sdks.ts`): the handler is
 * taught `(config, context)`, and cells written as `({ config, context })` or
 * `function (init) { init.context }` get the same context (finding 766fc3cb:
 * a generated entity-detail cell read its record from the first argument and
 * drew its "open this from a record" fallback). The first argument is still
 * the config: its own keys are unchanged.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SYNAP_VIEW_SDK, SYNAP_WIDGET_SDK } from "./frame-sdks.js";
import { CELL_BRIDGE_WRITE_WAIT_OVER } from "./write-ops.js";

const ENTITY_ID = "b25e9b3e-0000-4000-8000-000000000001";

type Handler = (...args: unknown[]) => void;

/** A frame window running only the SDK; `init` posts what the host posts. */
function frame() {
  const listeners: Array<(e: { data: unknown }) => void> = [];
  const posted: unknown[] = [];
  const win: Record<string, unknown> = {
    parent: { postMessage: (msg: unknown) => posted.push(msg) },
    addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
      if (type === "message") listeners.push(fn);
    },
  };
  const doc = { documentElement: { setAttribute: () => {} } };
  new Function("window", "document", SYNAP_WIDGET_SDK)(win, doc);
  const synap = win.synap as { onInit: (fn: Handler) => void };
  return {
    onInit: (fn: Handler) => synap.onInit(fn),
    init: (config: unknown, context: Record<string, unknown>) =>
      listeners.forEach((fn) =>
        fn({ data: { type: "synap:init", config, context } })
      ),
    posted,
  };
}

const context = () => ({
  workspaceId: "w1",
  entityId: ENTITY_ID,
  sdkVersion: "2",
});

/** Each way a cell on a pod today reads its init; returns what it saw. */
function cells() {
  const seen: Record<string, unknown> = {};
  return {
    seen,
    objectForm: ({
      context,
      config,
    }: {
      context?: { entityId?: string };
      config?: unknown;
    }) => {
      seen.objectForm = { entityId: context?.entityId, config };
    },
    initForm: function (init: { context?: { entityId?: string } }) {
      seen.initForm = init.context ? init.context.entityId : undefined;
    },
    positional: (config: unknown, ctx: unknown) => {
      seen.positional = { config, ctx };
    },
  };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("onInit hands the context to every form a cell is written in", () => {
  it("({ context }) gets the record the host renders", () => {
    const f = frame();
    const c = cells();
    f.onInit(c.objectForm as Handler);
    f.init({}, context());
    expect((c.seen.objectForm as { entityId?: string }).entityId).toBe(
      ENTITY_ID
    );
  });

  it("function (init) { init.context.entityId } gets it", () => {
    const f = frame();
    const c = cells();
    f.onInit(c.initForm as Handler);
    f.init({}, context());
    expect(c.seen.initForm).toBe(ENTITY_ID);
  });

  it("(config, context) still gets both, the config first", () => {
    const f = frame();
    const c = cells();
    const sent = context();
    f.onInit(c.positional as Handler);
    f.init({ limit: 5 }, sent);
    const got = c.seen.positional as {
      config: Record<string, unknown>;
      ctx: unknown;
    };
    expect(got.config).toEqual({ limit: 5 });
    expect(got.ctx).toBe(sent);
  });

  it("the config's own keys, spread and JSON are unchanged", () => {
    const f = frame();
    let config: Record<string, unknown> = {};
    f.onInit(((c: Record<string, unknown>) => {
      config = c;
    }) as Handler);
    f.init({ limit: 5, title: "x" }, context());
    expect(Object.keys(config)).toEqual(["limit", "title"]);
    expect({ ...config }).toEqual({ limit: 5, title: "x" });
    expect(JSON.stringify(config)).toBe('{"limit":5,"title":"x"}');
    // ...and it is what the object form reads, without being one of its keys.
    expect((config.context as { entityId: string }).entityId).toBe(ENTITY_ID);
    expect(config.config).toBe(config);
  });

  it("a real context or config key in the config wins", () => {
    const f = frame();
    const c = cells();
    const sent = context();
    f.onInit(c.positional as Handler);
    f.init({ context: "mine", config: 7 }, sent);
    const got = c.seen.positional as {
      config: Record<string, unknown>;
      ctx: unknown;
    };
    expect(got.config.context).toBe("mine");
    expect(got.config.config).toBe(7);
    expect(Object.keys(got.config)).toEqual(["context", "config"]);
    expect(got.ctx).toBe(sent);
  });

  it("no config is an empty one, and the object form still gets the context", () => {
    const f = frame();
    const c = cells();
    f.onInit(c.objectForm as Handler);
    f.init(undefined, context());
    const got = c.seen.objectForm as { entityId?: string; config: object };
    expect(got.entityId).toBe(ENTITY_ID);
    expect(Object.keys(got.config)).toEqual([]);
  });

  it("a handler registered after init (the replay) gets the same, in every form", async () => {
    for (const form of ["objectForm", "initForm", "positional"] as const) {
      const f = frame();
      const c = cells();
      const sent = context();
      f.init({ limit: 5 }, sent);
      f.onInit(c[form] as Handler);
      expect(c.seen[form]).toBeUndefined();
      await flush();
      if (form === "objectForm")
        expect((c.seen.objectForm as { entityId?: string }).entityId).toBe(
          ENTITY_ID
        );
      if (form === "initForm") expect(c.seen.initForm).toBe(ENTITY_ID);
      if (form === "positional") {
        const got = c.seen.positional as { config: unknown; ctx: unknown };
        expect(got.config).toEqual({ limit: 5 });
        expect(Object.keys(got.config as object)).toEqual(["limit"]);
        expect(got.ctx).toBe(sent);
      }
      expect(f.posted).toContainEqual({ type: "synap:ready" });
    }
  });

  it("a second late handler on the same init still reads it", async () => {
    const f = frame();
    const c = cells();
    f.init({ limit: 5 }, context());
    f.onInit(c.initForm as Handler);
    await flush();
    f.onInit(c.objectForm as Handler);
    await flush();
    expect(c.seen.initForm).toBe(ENTITY_ID);
    expect((c.seen.objectForm as { entityId?: string }).entityId).toBe(
      ENTITY_ID
    );
  });
});

describe("a call's own time limit (window.__synap)", () => {
  afterEach(() => vi.useRealTimers());

  it("a save may wait longer than a read, up to the host's limit", async () => {
    vi.useFakeTimers();
    const win: Record<string, unknown> = {
      parent: { postMessage: () => {} },
      addEventListener: () => {},
    };
    new Function("window", "document", SYNAP_VIEW_SDK)(win, {});
    const { mutate } = win.__synap as {
      mutate: (op: string, p: object, o?: object) => Promise<unknown>;
    };
    const ended: string[] = [];
    const ask = (name: string, options?: object) =>
      void mutate("save_slides", {}, options).catch(() => ended.push(name));
    ask("usual");
    ask("own", { timeoutMs: 30_000 });
    ask("endless", { timeoutMs: 1e9 });
    ask("nonsense", { timeoutMs: -1 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ended).toEqual(["usual", "nonsense"]);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(ended).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toEqual(["usual", "nonsense", "own"]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ended).toHaveLength(4);
  });
});

describe("capture_text's own wait (window.__synap)", () => {
  afterEach(() => vi.useRealTimers());

  it("waits the host's 90 s (30 s for a link and for a sent line) whatever the cell asks, the others keep the usual, and a timeout never says 'not saved'", async () => {
    vi.useFakeTimers();
    const win: Record<string, unknown> = {
      parent: { postMessage: () => {} },
      addEventListener: () => {},
    };
    new Function("window", "document", SYNAP_VIEW_SDK)(win, {});
    const { mutate } = win.__synap as {
      mutate: (op: string, p: object, o?: object) => Promise<unknown>;
    };
    const ended: Record<string, string> = {};
    const ask = (name: string, op: string, options?: object) =>
      void mutate(op, {}, options).catch((e: Error) => {
        ended[name] = e.message;
      });
    ask("usual", "run_command");
    ask("keep", "keep_link");
    ask("send", "send_line");
    ask("capture", "capture_text");
    ask("capture-short", "capture_text", { timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Object.keys(ended)).toEqual(["usual"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(Object.keys(ended)).toEqual(["usual", "keep", "send"]);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(Object.keys(ended)).toEqual(["usual", "keep", "send"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(Object.keys(ended).sort()).toEqual([
      "capture",
      "capture-short",
      "keep",
      "send",
      "usual",
    ]);
    for (const message of Object.values(ended)) {
      expect(message).toBe(CELL_BRIDGE_WRITE_WAIT_OVER);
      expect(message).toMatch(/not known whether/i);
    }
  });
});

describe("a refused write, in both SDKs", () => {
  /** The write door of a frame running `sdk`, and the host's answer to it. */
  function door(sdk: string, global: "synap" | "__synap") {
    const listeners: Array<(e: { data: unknown }) => void> = [];
    const posted: Array<{ type: string; id: string }> = [];
    const win: Record<string, unknown> = {
      parent: { postMessage: (m: never) => posted.push(m) },
      addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
        if (type === "message") listeners.push(fn);
      },
    };
    const doc = { documentElement: { setAttribute: () => {} } };
    new Function("window", "document", SYNAP_WIDGET_SDK)(win, doc);
    if (sdk !== SYNAP_WIDGET_SDK)
      new Function("window", "document", sdk)(win, doc);
    const synap = win[global] as {
      mutate: (op: string, payload: object) => Promise<unknown>;
    };
    return async (answer: Record<string, unknown>) => {
      const sent = synap.mutate("save_slides", {});
      const { id } = posted.filter((m) => m.type === "synap:mutate").at(-1)!;
      const data = { type: "synap:mutate:result", id, ...answer };
      for (const fn of listeners) fn({ data });
      return sent.then(
        () => null,
        (e: Error & { status?: string; data?: unknown; code?: string }) => e
      );
    };
  }

  it.each([
    ["window.synap", SYNAP_WIDGET_SDK, "synap"],
    ["window.__synap", SYNAP_VIEW_SDK, "__synap"],
  ] as const)(
    "%s: the host's typed result arrives, beside its code",
    async (_name, sdk, global) => {
      const answer = door(sdk, global);
      expect(
        await answer({
          status: "denied",
          error: "Changed since.",
          data: { result: "conflict" },
        })
      ).toMatchObject({
        message: "Changed since.",
        status: "denied",
        data: { result: "conflict" },
      });
      expect(
        await answer({
          status: "denied",
          error: "No.",
          code: "FORBIDDEN",
          data: { result: "stale" },
        })
      ).toMatchObject({
        code: "FORBIDDEN",
        data: { result: "stale", code: "FORBIDDEN" },
      });
    }
  );
});
