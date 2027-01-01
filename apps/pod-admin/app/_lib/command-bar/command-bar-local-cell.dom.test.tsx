// @vitest-environment jsdom
/**
 * The command bar drawn by a LOCAL pack's cell (`local:<slug>:<key>`, rule
 * renderer-work): the bar reads its cell through THE cell seam
 * (`useCellDefinition`), never straight from the pod. Until 22 Dec 2026 it
 * asked the pod (`widgetDefinitions.get`) for the local key, the pod knew no
 * such cell, the start failed, and ⌘K opened pod admin's own search: a
 * founder previewing a command-bar change from the local pack saw the old
 * box.
 *
 * Rows, each ruling out a wrong outcome:
 *  - through the real slot: once the local pack draws, the slot names the
 *    local cell, the frame is mounted from the local cell's code (never the
 *    pod asked for the local key), and ⌘K opens THAT cell once it is ready,
 *    never pod admin's bar (the founder's report, 22 Dec 2026);
 *  - its frame runs on the pack's own host modules, reads as the tab's
 *    draft, and has no write door while the tab's writes are off (rules out
 *    "a local cell runs on the pod's modules or writes to the pod");
 *  - a local key while the pack is not drawing is a failed start, so pod
 *    admin's bar opens (rules out "an empty bar");
 *  - a pod cell, the local pack on or not, is read from the pod, on the
 *    pod's modules, as its type (rules out "the seam changed the pod's
 *    bar").
 *
 * Real: `LocalPackProvider`, `useCellDefinition`, the slot's resolution
 * (`useObjectRenderer` over the local overlay), `ResolvedCommandBar`, the
 * frame and its host. Stood in: the dev server's two reads (`readLocalPack`,
 * `readLocalCell`) and its event stream, tRPC, the host modules read, the
 * theme and the language, pod admin's own bar (a probe).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  // What the pod answers `widgetDefinitions.get`, and the keys it was asked.
  podCell: undefined as unknown,
  podAsked: [] as string[],
  // The local cells the dev server was asked for.
  localAsked: [] as string[],
  // `useHostModules`' third argument (a local pack's module source).
  moduleSources: [] as unknown[],
  // The options each frame host was built with.
  hosts: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    renderers: {
      status: {
        useQuery: () => ({
          data: POD_STATUS,
          error: null,
          isLoading: false,
          refetch: () => {},
        }),
      },
    },
    profiles: {
      getEffectiveRenderers: {
        useQuery: () => ({
          data: UNBOUND,
          error: null,
          isLoading: false,
          refetch: () => {},
        }),
      },
    },
    sync: {
      getStatus: {
        useQuery: () => ({ data: undefined, error: null, isLoading: false }),
      },
    },
    widgetDefinitions: {
      get: {
        // As the pod answers: it knows its own cells, never a local key.
        useQuery: (
          input: { typeKey: string },
          opts?: { enabled?: boolean }
        ) => {
          if (opts?.enabled === false)
            return {
              data: undefined,
              error: null,
              isLoading: false,
              refetch: () => {},
            };
          h.podAsked.push(input.typeKey);
          return input.typeKey.startsWith("local:")
            ? {
                data: undefined,
                error: { message: "Not found", data: { code: "NOT_FOUND" } },
                isLoading: false,
                refetch: () => {},
              }
            : {
                data: h.podCell,
                error: null,
                isLoading: false,
                refetch: () => {},
              };
        },
      },
    },
  },
}));
vi.mock("../object/content/use-host-modules", () => ({
  useHostModules: (enabled: boolean, _code: string, source: unknown) => {
    if (enabled) h.moduleSources.push(source ?? null);
    return enabled
      ? { state: "ready", setSha256: "a", modules: MODULES, kitExports: [] }
      : { state: "loading" };
  },
}));
vi.mock("../object/content/local-pack/local-pack-reads", async (orig) => ({
  ...(await orig<
    typeof import("../object/content/local-pack/local-pack-reads")
  >()),
  readLocalPack: async () => ({ kind: "read", read: READ, problems: [] }),
  readLocalCell: async (_url: string, key: string) => {
    h.localAsked.push(key);
    return LOCAL_CELL;
  },
}));
vi.mock("../object/content/module-frame", async (orig) => {
  const real = await orig<typeof import("../object/content/module-frame")>();
  return {
    ...real,
    createModuleFrameHost: (
      options: Parameters<typeof real.createModuleFrameHost>[0]
    ) => {
      h.hosts.push(options as unknown as Record<string, unknown>);
      return real.createModuleFrameHost(options);
    },
  };
});
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));
vi.mock("../../../lib/i18n/locale-provider", async (orig) => ({
  ...(await orig<typeof import("../../../lib/i18n/locale-provider")>()),
  useConsoleLocale: () => "en",
}));
vi.mock("../object/content/frame-link-door", () => ({
  useFrameLinkDoor: () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push() {}, replace() {} }),
}));
// Pod admin's own bar, as a probe: whether it is open.
vi.mock("../../(admin)/components/search-modal", () => ({
  SearchModal: ({ isOpen }: { isOpen: boolean }) => (
    <span data-builtin={isOpen ? "open" : "closed"} />
  ),
}));
vi.mock("./voice-door", async (orig) => ({
  ...(await orig<typeof import("./voice-door")>()),
  useVoiceDoor: () => ({
    shown: false,
    setup: false,
    records: false,
    status: { state: "loading" as const },
    fetching: false,
    refetch() {},
  }),
}));

import {
  LocalPackProvider,
  forgetLocalCells,
} from "../object/content/local-pack/local-pack-provider";
import {
  LOCAL_PACK_SETTINGS_KEY,
  LOCAL_PACK_TAB_KEY,
} from "../object/content/local-pack/local-pack-store";
import type { LocalPackRead } from "../object/content/local-pack/local-pack-model";
import {
  CommandBarFrame,
  type CommandBarFrameState,
} from "./command-bar-frame";
import { ResolvedCommandBar } from "./resolved-command-bar";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const MODULES = {
  react: "export default {}",
  reactDom: "export default {}",
  reactDomClient: "export function createRoot() {}",
  jsxRuntime: "export function jsx() {}",
  tokensCss: ":root { --synap-color: black; }",
};
const LOCAL_KEY = "local:synap-renderers:command-bar";
const POD_KEY = "cell:synap-renderers:command-bar";
const PACK_URL = "http://127.0.0.1:4777";
const DRAFT = "11111111-1111-4111-8111-111111111111";
const LOCAL_CODE = "export default function LocalBar() { return null; }";
const POD_CODE = "export default function PodBar() { return null; }";
/** A cell's code as its frame's srcdoc carries it (base64, `utf8ToBase64`). */
const inSrcdoc = (code: string) => Buffer.from(code, "utf8").toString("base64");
const srcdocOf = () =>
  document.querySelector("iframe")?.getAttribute("srcdoc") ?? "";
const READ = {
  status: {
    bundle: {
      slug: "synap-renderers",
      version: "b-1",
      setSha256: "local-set",
      reactVersion: "19",
    },
    defaults: { "command-bar": "command-bar" },
    installed: [
      {
        key: POD_KEY,
        runtime: "frame",
        contentKind: "command-bar",
        viewTypes: [],
      },
    ],
    requires: null,
    build: { state: "ok", at: "2026-12-22T00:00:00.000Z" },
    session: null,
  },
  manifest: { setSha256: "local-set", kitExports: [], modules: [] },
  unmet: [],
  builtAt: "2026-12-22T00:00:00.000Z",
} as unknown as LocalPackRead;
const LOCAL_CELL = {
  typeKey: "cell:synap-renderers:command-bar",
  name: "Command bar",
  rendererType: "frame",
  rendererSource: LOCAL_CODE,
  sha256: "c",
  contentKind: "command-bar",
  viewRendererViewTypes: [],
  workspaceId: null,
  kitImports: [],
  // As the real bar declares it: a local pack still never speaks as the person.
  writes: [{ op: "entities.create" }, { op: "send_line" }],
  trustLevel: "installed",
  defaultConfig: {},
};
const CONTEXT = { workspaceId: null, projectId: null, anchor: null };
// The pod: Synap's pack names its bar cell, and nothing binds another.
const POD_STATUS = {
  bundle: {
    slug: "synap-renderers",
    version: "1.0.0",
    setSha256: "a",
    reactVersion: "19",
  },
  defaults: { "command-bar": "command-bar" },
  installed: [
    {
      key: POD_KEY,
      runtime: "frame",
      contentKind: "command-bar",
      viewTypes: [],
    },
  ],
};
const UNBOUND = {
  "entity-detail": { kind: "builtin" },
  sources: { "entity-detail": "default" },
};

class NoEvents {
  addEventListener() {}
  close() {}
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const states: CommandBarFrameState[] = [];

function mount(node: ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}
/** Let the dev server's reads answer and the tree draw from them. */
async function settle() {
  for (let i = 0; i < 10; i += 1) await act(async () => {});
}
const bar = (cellKey: string) => (
  <LocalPackProvider signedIn isAdmin>
    <CommandBarFrame
      cellKey={cellKey}
      open={false}
      context={CONTEXT}
      onClose={() => undefined}
      onState={(s) => states.push(s)}
    />
  </LocalPackProvider>
);
/** The bar as the provider draws it: the real slot, the real frame. */
const resolved = (isOpen: boolean) => (
  <LocalPackProvider signedIn isAdmin>
    <ResolvedCommandBar
      isOpen={isOpen}
      onClose={() => undefined}
      usePageContextSeam={() => CONTEXT}
      useScopeSeam={(page) => page}
      usePagesSeam={() => []}
      useItemsSeam={() => ({ items: [], run: () => undefined })}
    />
  </LocalPackProvider>
);
/** A message from the bar's own frame (the sandbox's opaque origin). */
function fromFrame(data: unknown) {
  const win = (document.querySelector("iframe") as HTMLIFrameElement)
    .contentWindow!;
  const event = new MessageEvent("message", { data, origin: "null" });
  Object.defineProperty(event, "source", { value: win });
  act(() => {
    window.dispatchEvent(event);
  });
}
function packOn() {
  window.localStorage.setItem(
    LOCAL_PACK_SETTINGS_KEY,
    JSON.stringify({ url: PACK_URL, use: { mode: "everything" } })
  );
  window.sessionStorage.setItem(
    LOCAL_PACK_TAB_KEY,
    JSON.stringify({ writes: false, draftId: DRAFT })
  );
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  window.localStorage.clear();
  window.sessionStorage.clear();
  forgetLocalCells();
  states.length = 0;
  h.podCell = undefined;
  h.podAsked = [];
  h.localAsked = [];
  h.moduleSources = [];
  h.hosts = [];
  vi.unstubAllGlobals();
});

describe("the command bar on a local pack's cell", () => {
  it("once the pack draws, the slot names the local cell, its frame runs it, and ⌘K opens it, never pod admin's bar", async () => {
    vi.stubGlobal("EventSource", NoEvents);
    packOn();
    h.podCell = {
      rendererType: "frame",
      rendererSource: POD_CODE,
    };
    mount(resolved(false));
    await settle();

    // The local cell came from the dev server; the pod was never asked for it.
    expect(h.localAsked).toContain("command-bar");
    expect(h.podAsked).not.toContain(LOCAL_KEY);
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(srcdocOf()).toContain(inSrcdoc(LOCAL_CODE));
    expect(srcdocOf()).not.toContain(inSrcdoc(POD_CODE));

    // On the local pack's own module set.
    const source = h.moduleSources.at(-1) as {
      manifest?: { setSha256?: string };
    } | null;
    expect(source?.manifest?.setSha256).toBe("local-set");
    // Its host reads as the draft and has no write door (writes off).
    const options = h.hosts.at(-1)!;
    expect(options.identity).toEqual({ typeKey: LOCAL_KEY });
    expect(options.readSurface).toEqual({ kind: "draft", draftId: DRAFT });
    expect(options.readOnly).toBe(true);
    expect(options.acts).toBeUndefined();

    // The cell starts; ⌘K opens it, and pod admin's bar stays closed.
    fromFrame({ type: "synap:mounted" });
    act(() => root!.render(resolved(true)));
    expect(
      document
        .querySelector("[data-command-bar-frame]")
        ?.getAttribute("data-command-bar-frame")
    ).toBe("open");
    expect(
      document.querySelector("[data-builtin]")?.getAttribute("data-builtin")
    ).toBe("closed");
  });

  it("a local key while the pack is not drawing is a failed start: pod admin's bar opens", async () => {
    vi.stubGlobal("EventSource", NoEvents);
    // No local pack in this browser.
    mount(bar(LOCAL_KEY));
    await settle();
    expect(states.at(-1)).toBe("failed");
    expect(document.querySelector("iframe")).toBeNull();
    expect(h.podAsked).not.toContain(LOCAL_KEY);
  });

  it("the installed bar may send a line and nothing else as the person; one that does not declare it, or was changed since, may not", async () => {
    vi.stubGlobal("EventSource", NoEvents);
    const writes = [{ op: "act" }, { op: "send_line" }];
    for (const [cell, acts] of [
      [{ writes, trustLevel: "installed" }, ["send_line"]],
      [{ writes, trustLevel: "generated" }, undefined],
      [{ writes: [{ op: "act" }], trustLevel: "installed" }, undefined],
    ] as const) {
      h.podCell = {
        rendererType: "frame",
        rendererSource: POD_CODE,
        ...cell,
      };
      mount(bar(POD_KEY));
      await settle();
      expect(h.hosts.at(-1)!.acts).toEqual(acts);
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("a pod cell is read from the pod, on the pod's modules, as its type", async () => {
    vi.stubGlobal("EventSource", NoEvents);
    packOn();
    h.podCell = {
      rendererType: "frame",
      rendererSource: POD_CODE,
    };
    mount(bar(POD_KEY));
    await settle();
    expect(h.podAsked).toContain(POD_KEY);
    expect(h.localAsked).toEqual([]);
    expect(srcdocOf()).toContain(inSrcdoc(POD_CODE));
    expect(h.moduleSources.at(-1)).toBeNull();
    const options = h.hosts.at(-1)!;
    expect(options.readSurface).toBeUndefined();
    expect(options.readOnly).toBeUndefined();
  });
});
