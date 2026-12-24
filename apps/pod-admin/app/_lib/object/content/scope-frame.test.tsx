/**
 * A frame that draws a space or a project WHOLE (the space map on its
 * console page, plan d6587451 wave 3):
 *
 *   - its anchor is the scope the host names, ahead of any entity or view;
 *   - the host's filters (`?layer=`) ride its context, in `synap:init` and
 *     `context()`, over the pod's `filters: {}`;
 *   - a project reads with the project lens: every read the frame asks goes
 *     to THE frame read door with the project's id, in the project's own
 *     space (else the first space it spans); a page never sends one;
 *   - it does not run on a failed context read: the failure names the step
 *     and offers Try again, and no frame is built.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  CellFrameHostModules,
  SurfaceContext,
} from "@synap-core/types/cell-bridge";

const h = vi.hoisted(() => ({
  answer: { data: undefined, isError: false } as {
    data?: unknown;
    isError: boolean;
    error?: { message: string } | null;
    refetch?: () => void;
  },
  asked: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    surfaces: {
      context: {
        useQuery: (input: unknown, opts: { enabled: boolean }) => {
          if (opts.enabled) h.asked.push(input);
          return opts.enabled
            ? { refetch: () => {}, ...h.answer }
            : { data: undefined, isError: false, refetch: () => {} };
        },
      },
    },
  },
}));

import { ModuleFrame, createModuleFrameHost } from "./module-frame";
import { readThroughFrameDoor } from "./frame-read-door";
import type { BridgeClient } from "./html-bridge-reads";
import {
  contextRequired,
  frameLensFor,
  moduleFrameAnchor,
  withHostFilters,
  type FrameContextState,
} from "./use-frame-context";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const PROJECT = "33333333-3333-4333-8333-333333333333";
const SPACE = "44444444-4444-4444-8444-444444444444";
const ENTITY = "11111111-1111-4111-8111-111111111111";
const TYPE = "cell:synap-renderers:space-map";
const MODULES: CellFrameHostModules = {
  react: "export default {}",
  reactDom: "export default {}",
  reactDomClient: "export function createRoot() {}",
  jsxRuntime: "export function jsx() {}",
  tokensCss: ":root { --synap-color: black; }",
};
const MAP = "export default function Map() { return null; }";

const projectContext = (
  over: Partial<SurfaceContext> = {}
): SurfaceContext => ({
  anchor: { kind: "project", id: PROJECT },
  workspaceId: SPACE,
  projectId: PROJECT,
  goalId: null,
  filters: {},
  brand: null,
  locale: "en",
  theme: "light",
  workspaceIds: [SPACE, "55555555-5555-4555-8555-555555555555"],
  ...over,
});
const ready = (context: SurfaceContext): FrameContextState => ({
  state: "ready",
  context,
});

describe("the anchor of a frame that draws a space or a project", () => {
  it("is the scope the host names, ahead of an entity or a view", () => {
    expect(
      moduleFrameAnchor({
        anchor: { kind: "project", id: PROJECT },
        entityId: ENTITY,
      })
    ).toEqual({ kind: "project", id: PROJECT });
    expect(
      moduleFrameAnchor({ anchor: { kind: "workspace", id: SPACE } })
    ).toEqual({
      kind: "workspace",
      id: SPACE,
    });
  });

  it("cannot run without its context; a record or a view still can", () => {
    expect(contextRequired({ kind: "workspace", id: SPACE })).toBe(true);
    expect(contextRequired({ kind: "project", id: PROJECT })).toBe(true);
    expect(contextRequired({ kind: "entity", id: ENTITY })).toBe(false);
    expect(contextRequired({ kind: "view", id: ENTITY })).toBe(false);
    expect(contextRequired(null)).toBe(false);
  });
});

describe("the host's filters ride the context", () => {
  it("lays the layer over the pod's filters", () => {
    const out = withHostFilters(
      ready(projectContext({ filters: { mode: "x" } })),
      {
        layer: "machinery",
      }
    );
    expect(out).toMatchObject({
      state: "ready",
      context: { filters: { mode: "x", layer: "machinery" } },
    });
  });

  it("leaves a context with no host filter, a loading or a failed one as it is", () => {
    const state = ready(projectContext());
    expect(withHostFilters(state, {})).toBe(state);
    expect(withHostFilters(state, undefined)).toBe(state);
    const failed: FrameContextState = { state: "failed", error: "boom" };
    expect(withHostFilters(failed, { layer: "data" })).toBe(failed);
  });

  it("synap:init carries the layer to the frame", async () => {
    const posted: Array<Record<string, unknown>> = [];
    const frame = {
      postMessage: (m: unknown) => posted.push(m as Record<string, unknown>),
    };
    const filtered = withHostFilters(ready(projectContext()), {
      layer: "outside",
    });
    const onMessage = createModuleFrameHost({
      frameWindow: () => frame,
      client: {} as BridgeClient,
      lens: { workspaceId: SPACE, projectId: PROJECT },
      identity: { typeKey: TYPE },
      theme: () => "light",
      context: {
        value: filtered.state === "ready" ? filtered.context : null,
      },
    });
    await onMessage({
      source: frame,
      origin: "null",
      data: { type: "synap:hello" },
      ports: [{ postMessage: (m: unknown) => frame.postMessage(m) }],
    });
    await onMessage({
      source: frame,
      origin: "null",
      data: { type: "synap:ready" },
    });
    const init = posted.find((m) => m.type === "synap:init") as {
      context: Record<string, unknown>;
    };
    expect(init.context).toMatchObject({
      workspaceId: SPACE,
      anchor: { kind: "project", id: PROJECT },
      projectId: PROJECT,
      filters: { layer: "outside" },
    });
  });
});

describe("a project reads with the project lens", () => {
  it("in the project's own space, else the first space it spans", () => {
    const project = { kind: "project" as const, id: PROJECT };
    expect(frameLensFor(project, null, ready(projectContext()))).toEqual({
      workspaceId: SPACE,
      projectId: PROJECT,
    });
    expect(
      frameLensFor(project, null, ready(projectContext({ workspaceId: null })))
    ).toEqual({ workspaceId: SPACE, projectId: PROJECT });
    // The page's own lens wins when it names one.
    expect(frameLensFor(project, "ws-page", ready(projectContext()))).toEqual({
      workspaceId: "ws-page",
      projectId: PROJECT,
    });
  });

  it("a space, a record or a view reads in the host's space, with no project", () => {
    for (const anchor of [
      { kind: "workspace" as const, id: SPACE },
      { kind: "entity" as const, id: ENTITY },
      null,
    ]) {
      expect(frameLensFor(anchor, SPACE, ready(projectContext()))).toEqual({
        workspaceId: SPACE,
        projectId: null,
      });
    }
  });

  it("a space frame carries the host's project FILTER; a project frame never does", () => {
    const ctx = ready(projectContext());
    expect(
      frameLensFor({ kind: "workspace", id: SPACE }, SPACE, ctx, "p-1")
    ).toEqual({ workspaceId: SPACE, projectId: null, projectFilter: "p-1" });
    // No filter, no key (a read without it is the whole-space read).
    expect(frameLensFor({ kind: "workspace", id: SPACE }, SPACE, ctx)).toEqual({
      workspaceId: SPACE,
      projectId: null,
    });
    // A frame in no space has nothing to narrow.
    expect(
      frameLensFor({ kind: "workspace", id: SPACE }, null, ctx, "p-1")
    ).toEqual({ workspaceId: null, projectId: null });
    // A project frame reads with the project lens: the filter is not sent with it.
    expect(
      frameLensFor({ kind: "project", id: PROJECT }, null, ctx, "p-1")
    ).toEqual({ workspaceId: SPACE, projectId: PROJECT });
  });

  it("every read of the frame goes to the door with the project", async () => {
    const calls: unknown[] = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: unknown) => {
            calls.push(input);
            return { projectId: PROJECT, spaces: [], omitted: 0 };
          },
        },
      },
    } as unknown as BridgeClient;
    const posted: Array<Record<string, unknown>> = [];
    const frame = {
      postMessage: (m: unknown) => posted.push(m as Record<string, unknown>),
    };
    const onMessage = createModuleFrameHost({
      frameWindow: () => frame,
      client,
      lens: { workspaceId: SPACE, projectId: PROJECT },
      identity: { typeKey: TYPE },
      theme: () => "light",
    });
    await onMessage({
      source: frame,
      origin: "null",
      data: { type: "synap:hello" },
      ports: [{ postMessage: (m: unknown) => frame.postMessage(m) }],
    });
    await onMessage({
      source: frame,
      origin: "null",
      data: {
        type: "synap:query",
        id: "r1",
        operation: "entities.get",
        // The frame may not choose its lens: dropped before the door.
        params: { id: ENTITY, projectId: "someone-elses-project" },
      },
    });
    expect(calls).toEqual([
      {
        surface: { kind: "cell", typeKey: TYPE },
        op: "entities.get",
        params: { id: ENTITY },
        workspaceId: SPACE,
        projectId: PROJECT,
        // The frame load the host stamped (logged by the door).
        loadId: expect.any(String),
        depth: 1,
      },
    ]);
  });

  describe("a refused project filter reaches the host", () => {
    const REFUSAL = {
      data: {
        code: "BAD_REQUEST",
        reasonCode: "FRAME_PROJECT_FILTER_UNSUPPORTED",
      },
    };
    /** A host whose door answers `failure`; the frame's read goes through it. */
    const run = async (
      failure: unknown,
      options: { projectFilter?: string; withHook?: boolean }
    ) => {
      const refused = vi.fn();
      const client = {
        surfaces: {
          frameRead: {
            query: async () => {
              throw failure;
            },
          },
        },
      } as unknown as BridgeClient;
      const posted: Array<Record<string, unknown>> = [];
      const frame = {
        postMessage: (m: unknown) => posted.push(m as Record<string, unknown>),
      };
      const onMessage = createModuleFrameHost({
        frameWindow: () => frame,
        client,
        lens: { workspaceId: SPACE, projectId: null },
        ...(options.projectFilter
          ? { projectFilter: options.projectFilter }
          : {}),
        ...(options.withHook === false
          ? {}
          : { onProjectFilterRefused: refused }),
        identity: { typeKey: TYPE },
        theme: () => "light",
      });
      await onMessage({
        source: frame,
        origin: "null",
        data: { type: "synap:hello" },
        ports: [{ postMessage: (m: unknown) => frame.postMessage(m) }],
      });
      await onMessage({
        source: frame,
        origin: "null",
        data: {
          type: "synap:query",
          id: "r1",
          operation: "entities.get",
          params: { id: ENTITY },
        },
      });
      return { refused, posted };
    };

    it("tells the page, and the frame still gets the error", async () => {
      const { refused, posted } = await run(REFUSAL, { projectFilter: "p-1" });
      expect(refused).toHaveBeenCalledTimes(1);
      expect(
        posted.some((m) => m.type === "synap:query:result" && "error" in m)
      ).toBe(true);
    });

    it("any other failure is not a refusal of the filter", async () => {
      const { refused } = await run(
        { data: { code: "FORBIDDEN", reasonCode: "FRAME_READ_UNDECLARED" } },
        { projectFilter: "p-1" }
      );
      expect(refused).not.toHaveBeenCalled();
    });

    it("with no filter, the same refusal is not the filter's", async () => {
      const { refused } = await run(REFUSAL, {});
      expect(refused).not.toHaveBeenCalled();
    });
  });

  it("a page never names a project: it reads in its own space", async () => {
    const calls: unknown[] = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: unknown) => {
            calls.push(input);
            return {};
          },
        },
      },
    } as unknown as BridgeClient;
    await readThroughFrameDoor(
      client,
      { kind: "document", id: ENTITY },
      "entities.get",
      { id: ENTITY },
      { workspaceId: SPACE, projectId: PROJECT }
    );
    expect(calls).toEqual([
      {
        surface: { kind: "document", id: ENTITY },
        op: "entities.get",
        params: { id: ENTITY },
      },
    ]);
  });
});

describe("a frame that draws a space or a project, when its context read failed", () => {
  it("names the step and offers Try again, and builds no frame", () => {
    h.answer = { data: undefined, isError: true, error: { message: "boom" } };
    const out = html(
      <ModuleFrame
        code={MAP}
        hostModules={MODULES}
        identity={{ typeKey: TYPE, anchor: { kind: "workspace", id: SPACE } }}
        workspaceId={SPACE}
        title="Map"
      />
    );
    expect(out).not.toContain("<iframe");
    expect(out).toContain("Couldn’t read what this shows.");
    expect(out).toContain("Try again");
  });

  it("asks the pod for the scope it draws", () => {
    h.asked.length = 0;
    h.answer = { data: projectContext(), isError: false };
    const out = html(
      <ModuleFrame
        code={MAP}
        hostModules={MODULES}
        identity={{ typeKey: TYPE, anchor: { kind: "project", id: PROJECT } }}
        workspaceId={null}
        title="Map"
      />
    );
    expect(h.asked[0]).toMatchObject({ kind: "project", id: PROJECT });
    expect(out).toContain("<iframe");
  });
});
