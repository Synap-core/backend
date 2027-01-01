// @vitest-environment jsdom
/**
 * A deck, or a page, saved from the page that draws it: `RenderedObject` mounted with the
 * props `document-view.tsx` gives it, the real resolution, cell, module frame
 * and host, down to the pod's client. Nothing in between is handed a value.
 *
 * Why it exists: every piece had its own green test (`bridge-writes.slides`,
 * `frame-unsaved.dom`) while the mount dropped the document's id on the way,
 * so every save on a pod was refused (30 Dec 2026).
 *
 *  - the drawn document's save reaches `documents.saveSlides`, and the frame
 *    hears the new revision; the page is read again;
 *  - another document's save is refused, and so is any save of a frame that
 *    draws no stored document yet, or that only has a room's document;
 *  - a page edited by hand: the same, through `documents.savePageLayout`;
 *  - a block's action from the same mount still reaches its own door;
 *  - a person who leaves while the frame holds a change is held;
 *  - its search of the whole pod reaches the door as one, and a cell that
 *    saves nothing by hand has its ask dropped.
 *
 * Stood in: the pod's answers (`trpc`) and the bundle's host modules. Not
 * covered: the frame's own code (a test posts what it posts) and that
 * `document-view.tsx` passes these props (its own test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const CELL = "cell:synap-renderers:slides";
const { pod, utils } = vi.hoisted(() => {
  const pod = {
    saveSlides: vi.fn(),
    savePageLayout: vi.fn(),
    answerOutput: vi.fn(),
    readAgain: vi.fn(),
    frameRead: vi.fn(),
    savesNothing: false,
  };
  const nothing = { invalidate: () => {} };
  return {
    pod,
    // One object for every render, as the real `useUtils` hands it.
    utils: {
      client: {
        documents: {
          saveSlides: { mutate: pod.saveSlides },
          savePageLayout: { mutate: pod.savePageLayout },
        },
        focusSessions: { answerOutput: { mutate: pod.answerOutput } },
        surfaces: { frameRead: { query: pod.frameRead } },
      },
      documents: { get: { invalidate: pod.readAgain } },
      entities: { get: nothing },
      views: { get: nothing, execute: nothing },
      proposals: nothing,
      signals: nothing,
    },
  };
});
vi.mock("../../../../lib/trpc", () => {
  const answer = (data: unknown) => ({
    isLoading: false,
    error: null,
    data,
    refetch: () => {},
  });
  const status = answer({
    bundle: {
      slug: "synap-renderers",
      version: "1",
      setSha256: "s",
      reactVersion: "19",
    },
    defaults: { slides: "slides", page: "page" },
    installed: ["slides", "page"].map((name) => ({
      key: `cell:synap-renderers:${name}`,
      runtime: "frame",
      contentKind: "document",
      viewTypes: [],
    })),
  });
  const cellOf = (name: string) =>
    answer({
      typeKey: `cell:synap-renderers:${name}`,
      rendererType: "frame",
      rendererSource: "export default function Drawn() { return null; }",
      workspaceId: null,
      trustLevel: "installed",
      writes: [{ op: "act" }, { op: `save_${name}` }],
    });
  // One object for every render, as a query hands it.
  const cells = {
    slides: cellOf("slides"),
    page: cellOf("page"),
    // The same installed cell, declaring no save of a page or of slides.
    reader: cellOf("nothing"),
  };
  const none = answer(undefined);
  return {
    trpc: {
      useUtils: () => utils,
      renderers: { status: { useQuery: () => status } },
      profiles: { getEffectiveRenderers: { useQuery: () => none } },
      widgetDefinitions: {
        get: {
          useQuery: (asked: { typeKey?: string }) =>
            pod.savesNothing
              ? cells.reader
              : asked?.typeKey?.endsWith(":page")
                ? cells.page
                : cells.slides,
        },
      },
      sync: { getStatus: { useQuery: () => none } },
      users: { me: { useQuery: () => none } },
      surfaces: { context: { useQuery: () => answer({ brand: null }) } },
    },
  };
});
vi.mock("./use-host-modules", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHostModules: () => ({
    state: "ready",
    modules: {
      react: "r",
      reactDom: "rd",
      reactDomClient: "rdc",
      jsxRuntime: "jsx",
      tokensCss: ":root{}",
    },
  }),
}));

import { createModuleFrameHost } from "./module-frame";
import { NOT_THIS_DECK, NOT_THIS_PAGE } from "./bridge-writes";
import { RenderedObject } from "./rendered-object";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DECK = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const deck = { kind: "slides" };
const saveOf = (documentId: string) => ({
  type: "synap:mutate",
  id: "s1",
  operation: "save_slides",
  payload: { documentId, baseRevision: 3, deck },
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  pod.saveSlides.mockReset().mockResolvedValue({ revision: 4 });
  pod.savePageLayout.mockReset().mockResolvedValue({ revision: 8 });
  pod.answerOutput.mockReset().mockResolvedValue({ ok: true });
  pod.readAgain.mockReset();
  pod.savesNothing = false;
  pod.frameRead.mockReset().mockResolvedValue({ rows: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

/** The document's page, and what its frame says and hears. */
async function openDeck(
  documentId: string,
  edits: "slides" | "page" = "slides"
) {
  await act(async () =>
    root.render(
      <RenderedObject
        subject={{
          kind: "document",
          documentId,
          documentType: "html",
          edits,
        }}
        workspaceId="ws-1"
        title="Plan"
        anchor={{ kind: "document", id: documentId }}
        fill
        fallback={() => <p>the page</p>}
      />
    )
  );
  const frame = host.querySelector("iframe");
  expect(frame).not.toBeNull();
  const heard: { type?: string }[] = [];
  const say = (data: unknown, port?: unknown) =>
    act(async () => {
      const event = new MessageEvent("message", { data, origin: "null" });
      Object.defineProperty(event, "source", { value: frame!.contentWindow });
      if (port) Object.defineProperty(event, "ports", { value: [port] });
      window.dispatchEvent(event);
    });
  await say(
    { type: "synap:hello" },
    { postMessage: (m: { type?: string }) => heard.push(m) }
  );
  return {
    say,
    /** What the host answered to a write. */
    answer: () => heard.filter((m) => m.type === "synap:mutate:result").at(-1),
  };
}

describe("a deck saved from its own page", () => {
  it("reaches the pod's save, the frame hears the revision, and the page is read again", async () => {
    const { say, answer } = await openDeck(DECK);
    await say(saveOf(DECK));
    expect(pod.saveSlides).toHaveBeenCalledExactlyOnceWith({
      documentId: DECK,
      baseRevision: 3,
      deck,
    });
    expect(answer()).toMatchObject({
      status: "approved",
      data: { revision: 4 },
    });
    expect(pod.readAgain).toHaveBeenCalledWith({ documentId: DECK });
  });

  it("another document's save is refused, whatever the frame says", async () => {
    const { say, answer } = await openDeck(DECK);
    await say(saveOf(OTHER));
    expect(answer()).toMatchObject({
      status: "denied",
      error: NOT_THIS_DECK,
      code: "FORBIDDEN",
    });
    expect(pod.saveSlides).not.toHaveBeenCalled();
  });

  it("the same frame turned to another document saves that one, and no longer the first", async () => {
    await openDeck(DECK);
    const { say, answer } = await openDeck(OTHER);
    await say(saveOf(DECK));
    expect(answer()).toMatchObject({ status: "denied", error: NOT_THIS_DECK });
    await say({ ...saveOf(OTHER), id: "s2" });
    expect(pod.saveSlides).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ documentId: OTHER })
    );
  });

  it("a document that is not stored yet has nothing to save to", async () => {
    const { say, answer } = await openDeck("");
    await say(saveOf(DECK));
    expect(answer()).toMatchObject({ status: "denied", error: NOT_THIS_DECK });
    expect(pod.saveSlides).not.toHaveBeenCalled();
  });

  it("the room's document gives no right to save it", async () => {
    const heard: unknown[] = [];
    const win = { postMessage: () => {} };
    const onMessage = createModuleFrameHost({
      frameWindow: () => win,
      client: utils.client as never,
      lens: { workspaceId: null, projectId: null },
      identity: { typeKey: CELL },
      documentId: DECK,
      acts: true,
      theme: () => "light",
      onStatus: () => {},
      onResize: () => {},
    });
    const event = (data: unknown, ports: unknown[] = []) =>
      ({ source: win, origin: "null", data, ports }) as never;
    await onMessage(
      event({ type: "synap:hello" }, [
        { postMessage: (m: unknown) => heard.push(m) },
      ])
    );
    await onMessage(event(saveOf(DECK)));
    expect(heard).toContainEqual(
      expect.objectContaining({ status: "denied", error: NOT_THIS_DECK })
    );
    expect(pod.saveSlides).not.toHaveBeenCalled();
  });

  it("a block's action from the same frame still reaches its own door", async () => {
    const { say } = await openDeck(DECK);
    await say({
      type: "synap:mutate",
      id: "a1",
      operation: "act",
      payload: {
        action: "answer-ask",
        subjectId: OTHER,
        fingerprint: "fp-1",
        input: { slot: "budget", text: "Yes" },
      },
    });
    expect(pod.answerOutput).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: OTHER, expectedLabel: "budget" })
    );
    expect(pod.saveSlides).not.toHaveBeenCalled();
  });

  it("holds a person who leaves while the frame has a change the pod does not", async () => {
    const { say } = await openDeck(DECK);
    const link = document.createElement("a");
    link.href = "/goals";
    document.body.append(link);
    const followed: string[] = [];
    const follow = (e: Event) => {
      if (!e.defaultPrevented) followed.push("goals");
      e.preventDefault();
    };
    document.addEventListener("click", follow);
    await say({ type: "synap:unsaved", state: "saving" });
    act(() => link.click());
    expect(followed).toEqual([]);
    await say({ type: "synap:unsaved", state: "saved" });
    expect(followed).toEqual(["goals"]);
    document.removeEventListener("click", follow);
  });
});

describe("the whole pod, searched from an editor", () => {
  const search = {
    type: "synap:query",
    id: "q1",
    operation: "palette.search",
    params: { query: "acme", lens: "pod" },
  };

  it.each(["slides", "page"] as const)(
    "%s: the ask reaches the door as the pod-wide lens, never as a param",
    async (edits) => {
      const { say } = await openDeck(DECK, edits);
      await say(search);
      expect(pod.frameRead).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          surface: { kind: "cell", typeKey: `cell:synap-renderers:${edits}` },
          op: "palette.search",
          params: { query: "acme" },
          workspaceId: "ws-1",
          podWide: true,
        })
      );
    }
  );

  it("a cell that saves nothing by hand reads in the page's space", async () => {
    pod.savesNothing = true;
    const { say } = await openDeck(DECK);
    await say(search);
    expect(pod.frameRead).toHaveBeenCalledTimes(1);
    expect(pod.frameRead.mock.calls[0]![0]).toMatchObject({
      workspaceId: "ws-1",
    });
    expect(pod.frameRead.mock.calls[0]![0]).not.toHaveProperty("podWide");
  });
});

describe("a page saved from its own page", () => {
  const page = { kind: "page" };
  const savePage = (documentId: string) => ({
    type: "synap:mutate",
    id: "p1",
    operation: "save_page",
    payload: { documentId, baseRevision: 7, page },
  });

  it("reaches the pod's save, the frame hears the revision, and the page is read again", async () => {
    const { say, answer } = await openDeck(DECK, "page");
    await say(savePage(DECK));
    expect(pod.savePageLayout).toHaveBeenCalledExactlyOnceWith({
      documentId: DECK,
      baseRevision: 7,
      page,
    });
    expect(answer()).toMatchObject({
      status: "approved",
      data: { revision: 8 },
    });
    expect(pod.readAgain).toHaveBeenCalledWith({ documentId: DECK });
    expect(pod.saveSlides).not.toHaveBeenCalled();
  });

  it("another document's save is refused, whatever the frame says", async () => {
    const { say, answer } = await openDeck(DECK, "page");
    await say(savePage(OTHER));
    expect(answer()).toMatchObject({
      status: "denied",
      error: NOT_THIS_PAGE,
      code: "FORBIDDEN",
    });
    expect(pod.savePageLayout).not.toHaveBeenCalled();
  });
});
