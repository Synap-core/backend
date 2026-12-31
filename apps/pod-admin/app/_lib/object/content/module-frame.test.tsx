/**
 * The module frame: its isolation (exact sandbox, srcdoc only, the policy
 * first), and pod admin's wiring of the shared frame host — a message from
 * another window or origin is ignored, ready → init with the host's context,
 * a write reaches the governed door stamped by the HOST (never the frame's
 * own lens or trust), a page refuses every write, a frame with no type
 * cannot write, and the pod's answer is handed to the host: a proposed
 * write's receipt carries its Review door, a refusal gets a failure receipt,
 * an applied one refreshes the page's reads. A frame mounts only near the
 * viewport, and starts hidden under its cover.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CELL_BRIDGE_WRITE_NEEDS_TYPE,
  CELL_BRIDGE_WRITE_REFUSED,
  CELL_FRAME_MOUNT_TIMEOUT_MS,
  CELL_FRAME_NO_ACTS,
  CELL_FRAME_PROPOSED_WRITE_REFUSED,
  CELL_FRAME_READY_TIMEOUT_MS,
  CELL_MODULE_FRAME_SANDBOX,
  buildCellModuleFrameCsp,
  type CellBridgeWriteOp,
  type CellFrameHostModules,
  type CellFrameProposed,
  type CellFrameStatus,
  type CellFrameViewNarrow,
  type CellFrameWriteRequest,
} from "@synap-core/types/cell-bridge";

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    // The frame's context (contract v3): none to wear here.
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

import {
  FRAME_INITIAL_HEIGHT,
  FRAME_START_RETRIES,
  FRAME_START_TIMEOUT_MS,
  ModuleFrame,
  ModuleFrameEnd,
  ModuleSandbox,
  RendererSkeleton,
  afterFrameStall,
  createModuleFrameHost,
  frameFailureSubject,
  moduleFrameChrome,
  moduleFrameFailure,
  moduleFrameStatusOf,
  observeNear,
  observeNearness,
  readsToRefresh,
  writeErrorReceipt,
  writeReceipt,
  type CellFramePageInit,
} from "./module-frame";
import type { FrameSurface } from "./frame-read-door";
import { REFUSED_WRITE_ANSWER, UNREAD_WRITE_ANSWER } from "./bridge-writes";
import { objectPage } from "./markdown-model";
import type { BridgeClient } from "./html-bridge-reads";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const iframes = (markup: string) => markup.match(/<iframe\b[^>]*>/gi) ?? [];
function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag);
  return m ? m[1]! : null;
}
const unescape = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

const MODULES: CellFrameHostModules = {
  react: "export default {}",
  reactDom: "export default {}",
  reactDomClient: "export function createRoot() {}",
  jsxRuntime: "export function jsx() {}",
  tokensCss: ":root { --synap-color: black; }",
};
const CARD = "export default function Card() { return null; }";
const TYPE = "cell:acme:board";
const VIEW = "22222222-2222-4222-8222-222222222222";
const ENTITY = "11111111-1111-4111-8111-111111111111";

describe("ModuleSandbox — the isolation", () => {
  const [tag] = iframes(
    html(<ModuleSandbox srcDoc="<p>x</p>" title="Board" />)
  );

  it("is one iframe whose sandbox is EXACTLY the module frame's", () => {
    expect(attr(tag!, "sandbox")).toBe(CELL_MODULE_FRAME_SANDBOX);
    expect(attr(tag!, "sandbox")).toBe("allow-scripts allow-modals");
  });

  it("never grants same-origin, forms, popups or top navigation", () => {
    const sandbox = attr(tag!, "sandbox")!.split(/\s+/);
    for (const token of [
      "allow-same-origin",
      "allow-forms",
      "allow-popups",
      "allow-top-navigation",
    ]) {
      expect(sandbox).not.toContain(token);
    }
  });

  it("delegates no permission, sends no referrer, has no src, is named", () => {
    expect(attr(tag!, "allow")).toBe("");
    expect(attr(tag!, "referrerpolicy")).toBe("no-referrer");
    expect(attr(tag!, "src")).toBeNull();
    expect(attr(tag!, "title")).toBe("Board");
  });

  it("a frame inline in a page wears its ring; a frame that IS the page's body (bare) wears none", () => {
    expect(attr(tag!, "class")).toContain("ring-1");
    const [bare] = iframes(
      html(<ModuleSandbox srcDoc="<p>x</p>" title="Document" bare />)
    );
    expect(attr(bare!, "class")).not.toContain("ring-1");
    expect(attr(bare!, "class")).not.toContain("rounded-lg");
  });
});

describe("ModuleFrame — what it runs", () => {
  it("runs the cell in one frame, the policy FIRST in its srcdoc", () => {
    const out = html(
      <ModuleFrame
        code={CARD}
        hostModules={MODULES}
        identity={{ typeKey: TYPE }}
        workspaceId="ws-1"
        title="Card"
      />
    );
    const frames = iframes(out);
    expect(frames).toHaveLength(1);
    expect(attr(frames[0]!, "sandbox")).toBe(CELL_MODULE_FRAME_SANDBOX);
    expect(attr(frames[0]!, "src")).toBeNull();
    const srcdoc = unescape(attr(frames[0]!, "srcdoc")!);
    const csp = `<meta http-equiv="Content-Security-Policy" content="${buildCellModuleFrameCsp([])}">`;
    expect(srcdoc.indexOf(csp)).toBeGreaterThan(0);
    // Nothing loads before the policy: it is the head's first element.
    expect(srcdoc.indexOf("<head>\n" + csp)).toBeGreaterThan(0);
    expect(srcdoc.indexOf(csp)).toBeLessThan(srcdoc.indexOf("--synap-color"));
    expect(srcdoc.indexOf(csp)).toBeLessThan(srcdoc.indexOf("<script"));
  });

  it("does not run a cell that needs the kit this bundle lacks, and says why", () => {
    const out = html(
      <ModuleFrame
        code={`import { Card } from "@synap/kit";\n${CARD}`}
        hostModules={MODULES}
        identity={{ typeKey: TYPE }}
        workspaceId="ws-1"
        title="Card"
      />
    );
    expect(iframes(out)).toHaveLength(0);
    expect(out).toContain("This needs parts this pod doesn’t have.");
    expect(out).toContain("@synap/kit");
  });

  it("does not run a cell that loads code from the network", () => {
    const out = html(
      <ModuleFrame
        code={CARD}
        deps={{ "left-pad": "1.0.0" }}
        hostModules={MODULES}
        identity={{ typeKey: TYPE }}
        workspaceId="ws-1"
        title="Card"
      />
    );
    expect(iframes(out)).toHaveLength(0);
    expect(out).toContain("This can’t run here.");
    expect(out).toContain("left-pad");
  });
});

// ── The host wiring, driven with a fake window and a recording client ──

type Posted = { message: Record<string, unknown> };

function harness(
  opts: {
    mechanism?: "module" | "page";
    typeKey?: string;
    answer?: unknown;
    locale?: "en" | "fr";
    /** What the frame read door throws, when it refuses. */
    readError?: Error;
    /** The proposed state the host hands a declaring cell (contract v9). */
    proposed?: CellFrameProposed;
    /** A local pack's cell with writes off (`local-pack/`). */
    readOnly?: boolean;
    /** The surface its reads are checked as. */
    readSurface?: FrameSurface;
    /** A page cell's place (frame contract 37). */
    pageInit?: CellFramePageInit;
    /** The host's search and stage filter (frame contract 55). */
    narrow?: CellFrameViewNarrow;
    /** The person-gesture ops the frame may send. */
    acts?: boolean | readonly CellBridgeWriteOp[];
  } = {}
) {
  const posted: Posted[] = [];
  const frame = {
    postMessage: (message: unknown) =>
      posted.push({ message: message as Record<string, unknown> }),
  };
  const calls: Array<[string, unknown, unknown]> = [];
  const door = (name: string) => async (input: unknown, options?: unknown) => {
    calls.push([name, input, options]);
    return opts.answer ?? { status: "updated" };
  };
  const client = {
    entities: {
      create: { mutate: door("entities.create") },
      update: { mutate: door("entities.update") },
      delete: { mutate: door("entities.delete") },
      get: { query: door("entities.get") },
    },
    relations: { create: { mutate: door("relations.create") } },
    sendLine: { send: { mutate: door("sendLine.send") } },
    // THE frame read door: every read of the frame, as its surface.
    surfaces: {
      frameRead: {
        query: async (input: unknown, options?: unknown) => {
          calls.push(["surfaces.frameRead", input, options]);
          if (opts.readError) throw opts.readError;
          return opts.answer ?? { id: ENTITY };
        },
      },
    },
  } as unknown as BridgeClient;
  const answers: unknown[] = [];
  const statuses: CellFrameStatus[] = [];
  const onMessage = createModuleFrameHost({
    frameWindow: () => frame,
    client,
    lens: { workspaceId: "ws-1" },
    identity: {
      ...(opts.typeKey === undefined
        ? { typeKey: TYPE }
        : opts.typeKey
          ? { typeKey: opts.typeKey }
          : {}),
      viewId: VIEW,
      entityId: ENTITY,
    },
    theme: () => "dark",
    ...(opts.locale ? { locale: () => opts.locale! } : {}),
    mechanism: opts.mechanism,
    ...(opts.acts ? { acts: opts.acts } : {}),
    ...(opts.proposed ? { proposed: opts.proposed } : {}),
    ...(opts.readOnly ? { readOnly: true } : {}),
    ...(opts.readSurface ? { readSurface: opts.readSurface } : {}),
    ...(opts.pageInit ? { pageInit: opts.pageInit } : {}),
    ...(opts.narrow ? { narrow: () => opts.narrow } : {}),
    onWriteAnswer: (r) => answers.push(r),
    onStatus: (s) => statuses.push(s),
  });

  // The frame's document hands over its reply port first (`frame-channel.ts`
  // in the types leaf): every answer reaches it there, never on its window.
  void onMessage({
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [
      {
        postMessage: (m: unknown) => {
          if ((m as { type?: unknown }).type !== "synap:channel:ready")
            frame.postMessage(m);
        },
      },
    ],
  });
  const send = (data: unknown, source: unknown = frame, origin = "null") =>
    onMessage({ source, origin, data });
  return { posted, calls, answers, statuses, send, frame };
}

const UPDATE = {
  type: "synap:mutate",
  id: "w1",
  operation: "update_entity",
  payload: {
    id: ENTITY,
    properties: { status: "done" },
    expectedStatus: "doing",
    // The frame may not choose its lens or its trust: dropped.
    workspaceId: "someone-elses-space",
    viewContext: { typeKey: "cell:evil:trusted" },
    trusted: true,
  },
};

describe("createModuleFrameHost — which messages count", () => {
  it("ignores a message from another window", async () => {
    const h = harness();
    await h.send({ type: "synap:ready" }, { postMessage: () => {} });
    await h.send(UPDATE, {});
    expect(h.posted).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("ignores a message whose origin is not the sandbox's opaque one", async () => {
    const h = harness();
    await h.send({ type: "synap:ready" }, h.frame, "https://evil.example");
    expect(h.posted).toEqual([]);
  });

  it("answers ready with init, once, carrying the host's context", async () => {
    const h = harness();
    await h.send({ type: "synap:ready" });
    await h.send({ type: "synap:ready" });
    expect(h.posted).toHaveLength(1);
    const init = h.posted[0]!.message as {
      type: string;
      context: Record<string, unknown>;
    };
    expect(init.type).toBe("synap:init");
    expect(init.context).toMatchObject({
      workspaceId: "ws-1",
      workspaceScope: { type: "workspace", workspaceId: "ws-1" },
      viewId: VIEW,
      entityId: ENTITY,
      theme: "dark",
      sdkVersion: "2",
    });
  });

  it("a page cell's init carries where it is placed and the host's inset; any other none", async () => {
    // Frame contract 37: the host tells a page cell (and only it,
    // `cellPageInit`) where it sits and how much of its top row the host's
    // window controls take.
    const page = harness({
      pageInit: { placement: "side", hostInset: { start: 0, end: 84 } },
    });
    await page.send({ type: "synap:ready" });
    expect(
      (page.posted[0]!.message as { context: Record<string, unknown> }).context
    ).toMatchObject({
      placement: "side",
      hostInset: { start: 0, end: 84 },
      theme: "dark",
    });

    const plain = harness();
    await plain.send({ type: "synap:ready" });
    const context = (
      plain.posted[0]!.message as { context: Record<string, unknown> }
    ).context;
    expect(context).not.toHaveProperty("placement");
    expect(context).not.toHaveProperty("hostInset");
  });

  it("init carries the console's language when the host knows it, and none otherwise", async () => {
    const fr = harness({ locale: "fr" });
    await fr.send({ type: "synap:ready" });
    expect(
      (fr.posted[0]!.message as { context: Record<string, unknown> }).context
    ).toMatchObject({ locale: "fr", theme: "dark" });

    const none = harness();
    await none.send({ type: "synap:ready" });
    expect(
      (none.posted[0]!.message as { context: Record<string, unknown> }).context
    ).not.toHaveProperty("locale");
  });
});

describe("createModuleFrameHost — the host's narrow (frame contract 55)", () => {
  it("init carries the host's search and stage filter when it has one, and none otherwise", async () => {
    const narrowed = harness({
      narrow: { search: "acme", statuses: ["open"] },
    });
    await narrowed.send({ type: "synap:ready" });
    expect(
      (narrowed.posted[0]!.message as { context: Record<string, unknown> })
        .context
    ).toMatchObject({ narrow: { search: "acme", statuses: ["open"] } });

    const none = harness();
    await none.send({ type: "synap:ready" });
    expect(
      (none.posted[0]!.message as { context: Record<string, unknown> }).context
    ).not.toHaveProperty("narrow");
  });
});

describe("moduleFrameStatusOf — what a frame's status draws", () => {
  it("ready draws the cell; an error the failed state; not-drawn the page's own content", () => {
    expect(moduleFrameStatusOf({ state: "ready" })).toBe("ready");
    expect(moduleFrameStatusOf({ state: "error", message: "boom" })).toBe(
      "failed"
    );
    expect(
      moduleFrameStatusOf({
        state: "error",
        message: "Not a list",
        reason: "not-drawn",
      })
    ).toBe("not-drawn");
  });

  it("a frame opened without its subject needs input, never a failure (diagnosis 906929e9)", () => {
    expect(
      moduleFrameStatusOf({
        state: "error",
        message: "This renderer was opened without anything to show.",
        reason: "needs-subject",
      })
    ).toBe("needs-input");
  });

  it("the seam: a frame's synap:error with reason needs-subject reaches the host as needs input", async () => {
    const h = harness();
    await h.send({ type: "synap:ready" });
    await h.send({
      type: "synap:error",
      message: "This renderer was opened without anything to show.",
      reason: "needs-subject",
    });
    const last = h.statuses.at(-1);
    expect(last).toMatchObject({ state: "error", reason: "needs-subject" });
    expect(moduleFrameStatusOf(last!)).toBe("needs-input");
    expect(moduleFrameFailure(last!)).toBeNull();
  });
});

describe("ModuleFrameEnd — a frame that is not running (finding 43a76bdd)", () => {
  const DOOR = <a href="/open/view/x">DOOR</a>;
  const HANDOFF = <p>HANDOFF-CARD</p>;
  /** What sits behind "Details", and only there. */
  const details = (out: string) => out.slice(out.indexOf(">Details<"));

  it("a cell that declines this object draws the page's own content, never a failure", () => {
    const out = html(
      <ModuleFrameEnd
        end="not-drawn"
        subject="view"
        notDrawn={HANDOFF}
        failedContent={HANDOFF}
        door={DOOR}
      />
    );
    expect(out).toBe("<p>HANDOFF-CARD</p>");
  });

  it("with no page content to show, a declined cell is one quiet line beside the door", () => {
    const out = html(
      <ModuleFrameEnd end="not-drawn" subject="view" door={DOOR} />
    );
    expect(out).toContain("This renderer doesn’t draw this.");
    expect(out).toContain("DOOR");
    expect(out).not.toContain("Couldn’t draw");
    expect(out).not.toContain("Try again");
  });

  it("a frame opened without its subject asks for one: Display's empty state, no failure, no Try again", () => {
    const out = html(
      <ModuleFrameEnd
        end="needs-input"
        subject="view"
        failedContent={HANDOFF}
        door={DOOR}
        onRetry={() => {}}
      />
    );
    expect(out).toContain('data-preview-state="empty"');
    expect(out).toContain(
      "This cell needs something to draw: pick a record or view"
    );
    expect(out).toContain("DOOR");
    expect(out).not.toContain("Couldn’t draw");
    expect(out).not.toContain("Try again");
    // The page's own content stays, under the state.
    expect(out.indexOf("This cell needs something")).toBeLessThan(
      out.indexOf("HANDOFF-CARD")
    );
  });

  it("a frame that never started names the step, its wait and its tries", () => {
    const out = html(
      <ModuleFrameEnd
        end="failed"
        failure={{ step: "start", attempts: 2 }}
        subject="view"
        failedContent={HANDOFF}
        door={DOOR}
        onRetry={() => {}}
      />
    );
    expect(out).toContain("Couldn’t draw this view");
    expect(out).toContain("The renderer didn’t start within 20 seconds.");
    expect(details(out)).toContain("Tries");
    expect(details(out)).toContain(">2<");
    expect(out).toContain("Try again");
    expect(out).toContain("DOOR");
    // The page's own content (its hand-off) stays, under the failure.
    expect(out.indexOf("Couldn’t draw this view")).toBeLessThan(
      out.indexOf("HANDOFF-CARD")
    );
  });

  it("a frame that stopped says so; its own words sit only behind Details", () => {
    const out = html(
      <ModuleFrameEnd
        end="failed"
        failure={{ step: "stopped", message: "rows is undefined" }}
        subject="view"
        onRetry={() => {}}
      />
    );
    expect(out).toContain("The renderer stopped.");
    expect(details(out)).toContain("rows is undefined");
    expect(out.slice(0, out.indexOf(">Details<"))).not.toContain(
      "rows is undefined"
    );
  });

  it("a failed frame names its renderer and what it was opened on, only behind Details", () => {
    const out = html(
      <ModuleFrameEnd
        end="failed"
        failure={{
          step: "stopped",
          message: "This renderer was opened without anything to show.",
        }}
        subject="cell"
        identity={{
          typeKey: "cell:synap-renderers:playbook",
          anchor: { kind: "playbook", id: "pb-1" },
        }}
        onRetry={() => {}}
      />
    );
    expect(details(out)).toContain("Renderer");
    expect(details(out)).toContain("cell:synap-renderers:playbook");
    expect(details(out)).toContain("Opened on");
    expect(details(out)).toContain("playbook pb-1");
    expect(out.slice(0, out.indexOf(">Details<"))).not.toContain(
      "cell:synap-renderers:playbook"
    );
  });

  it("frameFailureSubject: the renderer and the object, by kind and id (an entity by its kind's slug, a room by its channel, else nothing)", () => {
    expect(
      frameFailureSubject({
        typeKey: "cell:synap-renderers:entity-card",
        entityId: "e1",
        profileSlug: "note",
      })
    ).toEqual({
      renderer: "cell:synap-renderers:entity-card",
      kind: "note",
      id: "e1",
    });
    expect(
      frameFailureSubject({
        typeKey: "cell:synap-renderers:board",
        viewId: "v1",
      })
    ).toEqual({
      renderer: "cell:synap-renderers:board",
      kind: "view",
      id: "v1",
    });
    expect(
      frameFailureSubject({
        typeKey: "cell:synap-renderers:room",
        filters: { channelId: "c1" },
      })
    ).toEqual({
      renderer: "cell:synap-renderers:room",
      kind: "channel",
      id: "c1",
    });
    expect(frameFailureSubject({})).toEqual({
      renderer: null,
      kind: null,
      id: null,
    });
    const out = html(
      <ModuleFrameEnd
        end="failed"
        failure={{ step: "stopped" }}
        subject="cell"
        identity={{ typeKey: "cell:synap-renderers:board" }}
      />
    );
    expect(details(out)).toContain("nothing");
  });

  it("moduleFrameFailure: a frame's error is step 'stopped' with its words", () => {
    expect(moduleFrameFailure({ state: "error", message: "boom" })).toEqual({
      step: "stopped",
      message: "boom",
    });
    expect(moduleFrameFailure({ state: "ready" })).toBeNull();
    expect(
      moduleFrameFailure({
        state: "error",
        message: "Not a list",
        reason: "not-drawn",
      })
    ).toBeNull();
    expect(
      moduleFrameFailure({
        state: "error",
        message: "This renderer was opened without anything to show.",
        reason: "needs-subject",
      })
    ).toBeNull();
  });
});

describe("a frame that never starts is started again ONCE by itself", () => {
  it("one start waits the ready and mount windows (20 s)", () => {
    expect(FRAME_START_TIMEOUT_MS).toBe(
      CELL_FRAME_READY_TIMEOUT_MS + CELL_FRAME_MOUNT_TIMEOUT_MS
    );
    expect(FRAME_START_TIMEOUT_MS).toBe(20_000);
  });

  it("restarts once, then fails: never a loop", () => {
    expect(FRAME_START_RETRIES).toBe(1);
    expect(afterFrameStall(0)).toBe("restart");
    expect(afterFrameStall(1)).toBe("fail");
    expect(afterFrameStall(7)).toBe("fail");
  });
});

describe("createModuleFrameHost — writes", () => {
  it("sends a write to the governed door, stamped by the host, never the frame", async () => {
    const h = harness();
    await h.send(UPDATE);
    expect(h.calls).toHaveLength(1);
    const [name, input, options] = h.calls[0]!;
    expect(name).toBe("entities.update");
    expect(input).toEqual({
      id: ENTITY,
      properties: { status: "done" },
      expectedStatus: "doing",
      source: "user",
      viewContext: { typeKey: TYPE, viewId: VIEW },
    });
    // The host's lens rides as the request's space header.
    expect(options).toEqual({ context: { workspaceId: "ws-1" } });
    expect(h.posted.at(-1)!.message).toMatchObject({
      type: "synap:mutate:result",
      id: "w1",
      status: "approved",
    });
  });

  it("a proposed write: the frame reads 'proposed', and the host is handed the answer", async () => {
    const h = harness({ answer: { status: "proposed", proposalId: "p-1" } });
    await h.send(UPDATE);
    expect(h.posted.at(-1)!.message).toMatchObject({
      type: "synap:mutate:result",
      status: "proposed",
      proposalId: "p-1",
    });
    expect(h.answers).toEqual([{ status: "proposed", proposalId: "p-1" }]);
  });

  it("a page refuses every write, and nothing reaches the pod", async () => {
    const h = harness({ mechanism: "page" });
    await h.send(UPDATE);
    expect(h.calls).toEqual([]);
    expect(h.posted.at(-1)!.message).toMatchObject({
      type: "synap:mutate:result",
      status: "denied",
      error: CELL_BRIDGE_WRITE_REFUSED,
    });
  });

  it("a frame allowed ONE person-gesture op sends it, and no other; one allowed none sends none", async () => {
    const line = {
      type: "synap:mutate",
      id: "l1",
      operation: "send_line",
      payload: {
        targetKind: "track",
        targetId: ENTITY,
        text: "Use the new prices",
        clientRequestId: VIEW,
      },
    };
    const act = {
      type: "synap:mutate",
      id: "a1",
      operation: "act",
      payload: { action: "answer-ask", subjectId: ENTITY },
    };
    const bar = harness({
      acts: ["send_line"],
      answer: {
        conversationId: ENTITY,
        messageId: VIEW,
        delivery: "delivered",
      },
    });
    await bar.send(line);
    expect(bar.calls.map(([name]) => name)).toEqual(["sendLine.send"]);
    expect(bar.posted.at(-1)!.message).toMatchObject({ status: "approved" });
    await bar.send(act);
    expect(bar.calls).toHaveLength(1);
    expect(bar.posted.at(-1)!.message).toMatchObject({
      status: "denied",
      error: CELL_FRAME_NO_ACTS,
    });
    const none = harness({});
    await none.send(line);
    expect(none.calls).toEqual([]);
    expect(none.posted.at(-1)!.message).toMatchObject({
      status: "denied",
      error: CELL_FRAME_NO_ACTS,
    });
  });

  it("a frame with no type cannot write", async () => {
    const h = harness({ typeKey: "" });
    await h.send(UPDATE);
    expect(h.calls).toEqual([]);
    expect(h.posted.at(-1)!.message).toMatchObject({
      status: "denied",
      error: CELL_BRIDGE_WRITE_NEEDS_TYPE,
    });
  });

  const READ = {
    type: "synap:query",
    id: "r1",
    operation: "entities.get",
    // The frame may not choose its lens: dropped before the door.
    params: { id: ENTITY, workspaceId: "someone-elses-space" },
  };

  it("a read goes to THE frame read door as the cell's type, in the host's lens", async () => {
    const h = harness();
    await h.send(READ);
    expect(h.calls).toEqual([
      [
        "surfaces.frameRead",
        {
          surface: { kind: "cell", typeKey: TYPE },
          op: "entities.get",
          params: { id: ENTITY },
          workspaceId: "ws-1",
          loadId: expect.any(String),
          depth: 1,
        },
        undefined,
      ],
    ]);
    expect(h.posted.at(-1)!.message).toEqual({
      type: "synap:query:result",
      id: "r1",
      data: { id: ENTITY },
    });
  });

  it("a local pack's cell reads as the person's draft, in the host's lens (local-pack)", async () => {
    const draftId = "6f1c1f3e-8b1a-4c3e-9d1e-2a3b4c5d6e7f";
    const h = harness({ readSurface: { kind: "draft", draftId } });
    await h.send(READ);
    expect(h.calls).toEqual([
      [
        "surfaces.frameRead",
        {
          surface: { kind: "draft", draftId },
          op: "entities.get",
          params: { id: ENTITY },
          workspaceId: "ws-1",
          loadId: expect.any(String),
          depth: 1,
        },
        undefined,
      ],
    ]);
  });

  it("read-only (a local cell with writes off): every write is denied, no door is called", async () => {
    const h = harness({ readOnly: true });
    await h.send(UPDATE);
    expect(h.calls).toEqual([]);
    expect(h.posted.at(-1)!.message).toMatchObject({
      type: "synap:mutate:result",
      id: "w1",
      status: "denied",
    });
  });

  it("a read the door refuses reaches the frame as an error, never as data", async () => {
    const h = harness({
      readError: new Error(
        'This cell does not declare the read "entities.get" with these params, so the pod refuses it.'
      ),
    });
    await h.send(READ);
    const answer = h.posted.at(-1)!.message;
    expect(answer).toMatchObject({ type: "synap:query:result", id: "r1" });
    expect(answer.error).toContain("does not declare the read");
    expect(answer).not.toHaveProperty("data");
  });

  it("a frame with no type reads nothing: the door is never asked", async () => {
    const h = harness({ typeKey: "" });
    await h.send(READ);
    expect(h.calls).toEqual([]);
    expect(h.posted.at(-1)!.message).toMatchObject({
      type: "synap:query:result",
      id: "r1",
      error: "This view cannot read here.",
    });
  });
});

describe("ModuleFrame — start-up", () => {
  it("starts hidden under its skeleton, the skeleton at the frame's first height", () => {
    const out = html(
      <ModuleFrame
        code={CARD}
        hostModules={MODULES}
        identity={{ typeKey: TYPE }}
        workspaceId="ws-1"
        title="Card"
      />
    );
    const [frame] = iframes(out);
    expect(attr(frame!, "aria-hidden")).toBe("true");
    expect(frame).toMatch(/class="[^"]*\binvisible\b/);
    // The skeleton sits where the frame will, at the same height.
    expect(out.indexOf('aria-busy="true"')).toBeLessThan(
      out.indexOf("<iframe")
    );
    expect(out).toContain(`height:${FRAME_INITIAL_HEIGHT}px`);
    // It fades in through the motion token, never a literal duration.
    expect(frame).toContain("var(--synap-transition-fade-enter)");
  });

  it("a record's own content is its cover, instead of a skeleton", () => {
    const out = html(
      <ModuleFrame
        code={CARD}
        hostModules={MODULES}
        identity={{ typeKey: TYPE }}
        workspaceId="ws-1"
        title="Card"
        cover={<p>OWN-CONTENT</p>}
      />
    );
    expect(out).toContain("OWN-CONTENT");
    expect(out).not.toContain('aria-busy="true"');
    expect(iframes(out)).toHaveLength(1);
  });

  it("the skeleton's words follow what it draws", () => {
    expect(html(<RendererSkeleton subject="view" />)).toContain(
      "Drawing this view…"
    );
    expect(html(<RendererSkeleton subject="entity" />)).toContain(
      "Drawing this record…"
    );
    expect(html(<RendererSkeleton subject="cell" />)).toContain("Drawing…");
  });
});

describe("ModuleFrame — mounts only near the viewport", () => {
  afterEach(() => {
    delete (globalThis as { IntersectionObserver?: unknown })
      .IntersectionObserver;
  });

  it("with an observer, nothing is mounted (and no srcdoc built) until it is near", () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver =
      class {
        observe() {}
        disconnect() {}
      };
    const out = html(
      <ModuleFrame
        code={CARD}
        hostModules={MODULES}
        identity={{ typeKey: TYPE }}
        workspaceId="ws-1"
        title="Card"
      />
    );
    expect(iframes(out)).toHaveLength(0);
    expect(out).not.toContain("--synap-color");
    // A frame waiting to be seen is not loading: it is not announced.
    expect(out).not.toContain('role="status"');
  });

  it("observeNear fires once the element intersects, then stops looking", () => {
    const made: Array<{
      fire: (hit: boolean) => void;
      disconnected: boolean;
      margin?: string;
    }> = [];
    class FakeObserver {
      record: (typeof made)[number];
      constructor(
        cb: (entries: Array<{ isIntersecting: boolean }>) => void,
        init?: { rootMargin?: string }
      ) {
        this.record = {
          fire: (hit) => cb([{ isIntersecting: hit }]),
          disconnected: false,
          margin: init?.rootMargin,
        };
        made.push(this.record);
      }
      observe() {}
      disconnect() {
        this.record.disconnected = true;
      }
    }
    let near = 0;
    observeNear(
      {} as Element,
      () => (near += 1),
      FakeObserver as unknown as typeof IntersectionObserver
    );
    made[0]!.fire(false);
    expect(near).toBe(0);
    made[0]!.fire(true);
    expect(near).toBe(1);
    expect(made[0]!.disconnected).toBe(true);
    expect(made[0]!.margin).toBeTruthy();
  });

  it("without an observer it is near at once", () => {
    let near = 0;
    observeNear({} as Element, () => (near += 1), undefined);
    expect(near).toBe(1);
    const seen: boolean[] = [];
    observeNearness({} as Element, (n) => seen.push(n), undefined);
    expect(seen).toEqual([true]);
  });

  it("observeNearness reports every enter AND leave until stopped, at its margin", () => {
    const made: Array<{
      fire: (hit: boolean) => void;
      disconnected: boolean;
      margin?: string;
    }> = [];
    class FakeObserver {
      record: (typeof made)[number];
      constructor(
        cb: (entries: Array<{ isIntersecting: boolean }>) => void,
        init?: { rootMargin?: string }
      ) {
        this.record = {
          fire: (hit) => cb([{ isIntersecting: hit }]),
          disconnected: false,
          margin: init?.rootMargin,
        };
        made.push(this.record);
      }
      observe() {}
      disconnect() {
        this.record.disconnected = true;
      }
    }
    const seen: boolean[] = [];
    const stop = observeNearness(
      {} as Element,
      (n) => seen.push(n),
      FakeObserver as unknown as typeof IntersectionObserver,
      "0px"
    );
    made[0]!.fire(true);
    made[0]!.fire(false);
    made[0]!.fire(true);
    // A frame that left the screen is told so: it can unmount, and mount again.
    expect(seen).toEqual([true, false, true]);
    expect(made[0]!.disconnected).toBe(false);
    expect(made[0]!.margin).toBe("0px");
    stop?.();
    expect(made[0]!.disconnected).toBe(true);
  });
});

describe("writeReceipt — what the pod answered, with its one door", () => {
  const P = "44444444-4444-4444-8444-444444444444";

  it("sent for review: the receipt's door opens the request", () => {
    const receipt = writeReceipt({ status: "proposed", proposalId: P });
    const href = objectPage("proposal", P);
    expect(href).toContain(P);
    expect(receipt).toMatchObject({
      title: "Sent for review",
      tone: "default",
      undo: false,
      action: { label: "Review", href },
    });
  });

  it("sent for review with no request named: no door rather than a dead one", () => {
    expect(writeReceipt({ status: "proposed" })?.action).toBeUndefined();
  });

  it("refused: a failure receipt, the pod's sentence only when it is the pod's", () => {
    expect(
      writeReceipt({ status: "denied", error: "You may not change this deal." })
    ).toMatchObject({
      title: "Couldn’t save this change",
      description: "You may not change this deal.",
      tone: "danger",
    });
    for (const own of [UNREAD_WRITE_ANSWER, REFUSED_WRITE_ANSWER, undefined]) {
      expect(
        writeReceipt({ status: "denied", ...(own ? { error: own } : {}) })
      ).toMatchObject({
        title: "Couldn’t save this change",
        description: "Nothing changed. Try again.",
        tone: "danger",
      });
    }
  });

  it("applied: no receipt (the frame redraws the object)", () => {
    expect(writeReceipt({ status: "approved" })).toBeNull();
  });

  it("a door that threw: the pod's sentence only when typed, never an internal error", () => {
    expect(
      writeErrorReceipt({
        message: "This deal is locked.",
        data: { code: "CONFLICT" },
      })
    ).toMatchObject({ description: "This deal is locked.", tone: "danger" });
    expect(
      writeErrorReceipt({
        message: "TypeError: x is undefined",
        data: { code: "INTERNAL_SERVER_ERROR" },
      })
    ).toMatchObject({ description: "Nothing changed. Try again." });
  });

  it("the host hands every answer over, and a throw too", async () => {
    const errors: unknown[] = [];
    const frame = { postMessage: () => {} };
    const client = {
      entities: {
        update: {
          mutate: async () => {
            throw Object.assign(new Error("boom"), {
              data: { code: "INTERNAL_SERVER_ERROR" },
            });
          },
        },
      },
    } as unknown as BridgeClient;
    const onMessage = createModuleFrameHost({
      frameWindow: () => frame,
      client,
      lens: { workspaceId: "ws-1" },
      identity: { typeKey: TYPE },
      theme: () => "light",
      onWriteError: (err) => errors.push(err),
    });
    await onMessage({ source: frame, origin: "null", data: UPDATE });
    expect(errors).toHaveLength(1);
  });
});

describe("readsToRefresh — an applied write refreshes what the page shows", () => {
  const req = (op: string, payload: Record<string, unknown>) =>
    ({
      op,
      payload,
      viewContext: { typeKey: TYPE },
      source: "user",
      lens: { workspaceId: "ws-1" },
    }) as unknown as CellFrameWriteRequest;
  const OTHER = "33333333-3333-4333-8333-333333333333";

  it("the record it wrote, the record the frame draws, and its view", () => {
    expect(
      readsToRefresh(
        req("update_entity", { id: OTHER, properties: {} }),
        { status: "approved", data: { id: OTHER } },
        { typeKey: TYPE, viewId: VIEW, entityId: ENTITY }
      )
    ).toEqual({ entityIds: [OTHER, ENTITY], viewId: VIEW });
  });

  it("a new link refreshes both its ends; a new record, itself", () => {
    expect(
      readsToRefresh(
        req("create_relation", {
          sourceEntityId: ENTITY,
          targetEntityId: OTHER,
          type: "relates_to",
        }),
        { status: "approved", data: { id: "r-1" } },
        { typeKey: TYPE }
      ).entityIds.sort()
    ).toEqual([ENTITY, OTHER].sort());
    expect(
      readsToRefresh(
        req("create_entity", { profileSlug: "deal" }),
        { status: "approved", data: { id: OTHER, title: "Acme" } },
        { typeKey: TYPE }
      )
    ).toEqual({ entityIds: [OTHER] });
  });

  it("a write that did not apply refreshes nothing", () => {
    expect(
      readsToRefresh(
        req("delete_entity", { id: OTHER }),
        { status: "proposed", proposalId: "p" },
        { typeKey: TYPE, viewId: VIEW }
      )
    ).toEqual({ entityIds: [] });
  });
});

describe("createModuleFrameHost — a proposed state (frame contract v9)", () => {
  const PROPOSED: CellFrameProposed = {
    op: "update",
    fields: [
      {
        path: "properties.status",
        op: "change",
        before: "doing",
        after: "done",
        drift: "unchanged",
      },
    ],
  };

  it("init carries exactly the state it was handed, and none without one", async () => {
    const h = harness({ proposed: PROPOSED });
    await h.send({ type: "synap:ready" });
    const context = (
      h.posted[0]!.message as { context: Record<string, unknown> }
    ).context;
    expect(context.proposed).toEqual(PROPOSED);
    expect(context.entityId).toBe(ENTITY);

    const plain = harness();
    await plain.send({ type: "synap:ready" });
    expect(
      (plain.posted[0]!.message as { context: Record<string, unknown> }).context
    ).not.toHaveProperty("proposed");
  });

  it("every write from it is answered denied, and the pod's door is never asked", async () => {
    const h = harness({ proposed: PROPOSED });
    await h.send(UPDATE);
    expect(h.calls).toEqual([]);
    expect(h.answers).toEqual([]);
    expect(h.posted.at(-1)!.message).toMatchObject({
      type: "synap:mutate:result",
      id: "w1",
      status: "denied",
      error: CELL_FRAME_PROPOSED_WRITE_REFUSED,
    });
  });
});

describe("moduleFrameChrome — a placed control cell is shown directly", () => {
  const base = {
    fill: false,
    bare: false,
    chrome: "card" as const,
    starting: false,
  };

  it("chrome none: no ring, no Full size row, the skeleton in the frame's own height", () => {
    expect(moduleFrameChrome({ ...base, chrome: "none" })).toEqual({
      sandboxBare: true,
      sizeRow: false,
      ownSkeletonHeight: true,
    });
  });

  it("every other caller keeps what it saw: a card has its ring and its Full size row; bare drops only the ring; fill drops both", () => {
    expect(moduleFrameChrome(base)).toEqual({
      sandboxBare: false,
      sizeRow: true,
      ownSkeletonHeight: false,
    });
    expect(moduleFrameChrome({ ...base, bare: true })).toEqual({
      sandboxBare: true,
      sizeRow: true,
      ownSkeletonHeight: false,
    });
    expect(moduleFrameChrome({ ...base, fill: true })).toEqual({
      sandboxBare: true,
      sizeRow: false,
      ownSkeletonHeight: false,
    });
    expect(moduleFrameChrome({ ...base, starting: true }).sizeRow).toBe(false);
  });

  it("a skeleton takes the height it is given, else the frame's first", () => {
    const h = (el: ReactElement) => /height:(\d+)px/.exec(html(el))?.[1];
    expect(h(<RendererSkeleton height={240} />)).toBe("240");
    expect(h(<RendererSkeleton />)).toBe(String(FRAME_INITIAL_HEIGHT));
  });
});
