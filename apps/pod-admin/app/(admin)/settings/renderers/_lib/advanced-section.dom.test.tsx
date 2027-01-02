// @vitest-environment jsdom
/**
 * Advanced is closed at rest, and open by itself on a problem that needs the
 * person (a failed signature, a local pack that does not answer).
 */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  sourceState: "ok",
  connection: { state: "off" } as { state: string },
}));

vi.mock("../../../../../lib/trpc", () => {
  const answer = (data: unknown) => ({
    data,
    error: null,
    isError: false,
    isLoading: false,
  });
  return {
    trpc: {
      marketplace: {
        sources: {
          list: {
            useQuery: () =>
              answer([
                {
                  official: true,
                  state: h.sourceState,
                  keyFingerprint: null,
                  message: null,
                },
              ]),
          },
        },
      },
      renderers: { status: { useQuery: () => answer(undefined) } },
    },
  };
});
vi.mock(
  "../../../../_lib/object/content/local-pack/local-pack-provider",
  () => ({
    useLocalPack: () => ({
      available: true,
      settings: null,
      tab: null,
      connection: h.connection,
    }),
  })
);

import { AdvancedSection } from "./advanced-section";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.sourceState = "ok";
  h.connection = { state: "off" };
});

async function draw() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      createElement(AdvancedSection, null, createElement("i", { id: "inside" }))
    );
  });
}

const inside = () => document.querySelector("#inside");

describe("Advanced on Settings › Renderers", () => {
  it("hides its cards at rest", async () => {
    await draw();
    expect(inside()).toBeNull();
  });

  it("opens on a failed signature", async () => {
    h.sourceState = "bad_signature";
    await draw();
    expect(inside()).not.toBeNull();
  });

  it("opens on a local pack that does not answer", async () => {
    h.connection = { state: "not-answering" };
    await draw();
    expect(inside()).not.toBeNull();
  });
});
