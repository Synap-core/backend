/**
 * The seam (`RendererSource`): the pod's reads stay the pod's, a local pack
 * layers over them. Driven from the pod's real wire shape through the real
 * parsers, nothing hand-built in between:
 *
 *  1. STATUS: `objectRendererState` answers the pod's cell with no local
 *     pack, the local cell for a chosen type, the pod's again for a type the
 *     local pack lacks;
 *  2. MODULES: a local frame's modules come from the local fetcher, never
 *     the pod's module door; a pod frame's from the pod.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { setPodAddress } from "../../../../../lib/pod-address";
import { drawnRenderer } from "../renderer-switch-model";
import { objectRendererState } from "../use-object-renderer";
import {
  forgetHostModuleDownloads,
  hostModuleDownload,
  startHostModuleDownloads,
} from "../host-module-fetch";
import type { LocalPackOverlay } from "./local-pack-model";

const POD_STATUS = {
  bundle: {
    slug: "synap-renderers",
    version: "h-pod",
    setSha256: "pod-set",
    reactVersion: "19",
  },
  defaults: { views: { table: "collection" } },
  installed: [
    {
      key: "cell:synap-renderers:collection",
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["table"],
    },
  ],
};
const ok = (data: unknown) => ({ isLoading: false, error: null, data });

const LOCAL: LocalPackOverlay = {
  slug: "synap-renderers",
  defaults: { views: { table: "collection", calendar: "collection" } },
  installed: [
    {
      key: "cell:synap-renderers:collection",
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["table", "calendar"],
    },
  ],
  use: { mode: "types", types: ["views.table", "views.calendar"] },
};

const view = (viewType: string): RendererSubject => ({
  kind: "view",
  viewId: `v-${viewType}`,
  viewType,
});
const cellOf = (s: ReturnType<typeof objectRendererState>) =>
  s.state === "resolved" && s.resolution.kind === "cell"
    ? s.resolution.ref.cellKey
    : s.state === "resolved"
      ? s.resolution.kind
      : s.state;

describe("status: the pod's resolution, then the local pack over it", () => {
  it("no local pack: the pod's cell", () => {
    expect(
      cellOf(
        objectRendererState({ subject: view("table"), status: ok(POD_STATUS) })
      )
    ).toBe("cell:synap-renderers:collection");
  });

  it("a chosen type: the local cell", () => {
    expect(
      cellOf(
        objectRendererState({
          subject: view("table"),
          status: ok(POD_STATUS),
          localOverlay: LOCAL,
        })
      )
    ).toBe("local:synap-renderers:collection");
  });

  it("a type the pod cannot draw but the local pack declares: the local cell", () => {
    expect(
      cellOf(
        objectRendererState({
          subject: view("calendar"),
          status: ok(POD_STATUS),
        })
      )
    ).toBe("none");
    expect(
      cellOf(
        objectRendererState({
          subject: view("calendar"),
          status: ok(POD_STATUS),
          localOverlay: LOCAL,
        })
      )
    ).toBe("local:synap-renderers:collection");
  });

  it("the local cell is what the page draws, with or without a pod's cell", () => {
    for (const type of ["table", "calendar"]) {
      const subject = view(type);
      const state = objectRendererState({
        subject,
        status: ok(POD_STATUS),
        localOverlay: LOCAL,
      });
      expect(drawnRenderer(state, subject, null)).toEqual({
        cellKey: "local:synap-renderers:collection",
        applied: null,
      });
    }
  });

  it("a type the local pack lacks, or one not chosen: the pod's answer", () => {
    const tableOnly: LocalPackOverlay = {
      ...LOCAL,
      use: { mode: "types", types: ["views.calendar"] },
    };
    expect(
      cellOf(
        objectRendererState({
          subject: view("table"),
          status: ok(POD_STATUS),
          localOverlay: tableOnly,
        })
      )
    ).toBe("cell:synap-renderers:collection");
    expect(
      cellOf(
        objectRendererState({
          subject: view("map"),
          status: ok(POD_STATUS),
          localOverlay: { ...LOCAL, use: { mode: "everything" } },
        })
      )
    ).toBe("none");
  });

  it("the pod's status failing is a failure, local pack or not", () => {
    const failed = objectRendererState({
      subject: view("table"),
      status: {
        isLoading: false,
        error: { data: { httpStatus: 500 } },
        data: undefined,
      },
      localOverlay: LOCAL,
    });
    expect(failed.state).toBe("failed");
  });
});

describe("modules: a local frame's come from the local pack", () => {
  const fetchSpy = vi.fn(async () => new Response("pod bytes"));
  beforeEach(() => {
    forgetHostModuleDownloads();
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchSpy.mockClear();
    delete process.env.POD_PUBLIC_URL;
  });

  it("the local fetcher reads them; the pod's module door is never asked", async () => {
    const sha = "a".repeat(64);
    const local = vi.fn(async () => "local bytes");
    startHostModuleDownloads(
      {
        setSha256: "local-set",
        kitExports: [],
        modules: [{ module: "react", sha256: sha }],
      },
      null,
      false,
      local
    );
    await hostModuleDownload(sha)?.promise;
    expect(local).toHaveBeenCalledWith(sha);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(hostModuleDownload(sha)).toMatchObject({
      state: "ready",
      source: "local bytes",
    });
  });

  it("with no local fetcher, the pod's module door", async () => {
    // The console knows its pod before any child mounts (`app/providers.tsx`).
    process.env.POD_PUBLIC_URL = "https://pod.example.test";
    setPodAddress("https://pod.example.test");
    const sha = "b".repeat(64);
    startHostModuleDownloads(
      {
        setSha256: "pod-set",
        kitExports: [],
        modules: [{ module: "react", sha256: sha }],
      },
      null
    );
    await hostModuleDownload(sha)?.promise;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toContain(
      `/api/renderers/modules/${sha}`
    );
  });
});
