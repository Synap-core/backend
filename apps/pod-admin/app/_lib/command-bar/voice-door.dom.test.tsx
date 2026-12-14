// @vitest-environment jsdom
/**
 * `useVoiceDoor` asks the pod about dictation only while its input is in
 * view. The ⌘K bar is mounted, closed, on every page: asking on every page
 * load cost a pod-to-IS round trip of 0.85 to 6.2 s beside the first hop of
 * every /open page (live, 11 Dec 2026).
 *
 * Rows, each ruling out a wrong outcome:
 *  - a closed input never asks (rules out "every page load asks");
 *  - an input in view asks once (rules out "the microphone never shows");
 *  - a browser that cannot record never asks, open or not.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { setPodAddress } from "../../../lib/pod-address";
import { useVoiceDoor } from "./voice-door";

// The console knows its pod before any child mounts (`app/providers.tsx`).
setPodAddress("https://pod.test");

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function Probe({ active }: { active: boolean }) {
  useVoiceDoor({ active });
  return null;
}

async function draw(active: boolean, canRecord = true) {
  if (canRecord) {
    vi.stubGlobal("MediaRecorder", class {});
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: { getUserMedia: async () => ({}) },
    });
  } else {
    vi.stubGlobal("MediaRecorder", undefined);
  }
  const fetchSpy = vi.fn(async (_url: string) => ({
    ok: true,
    json: async () => ({ available: true, model: "m" }),
  }));
  vi.stubGlobal("fetch", fetchSpy);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={client}>
        <Probe active={active} />
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return fetchSpy;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

describe("useVoiceDoor: asked only while the input is in view", () => {
  it("a closed input never asks the pod", async () => {
    const fetchSpy = await draw(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("an input in view asks once", async () => {
    const fetchSpy = await draw(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]![0])).toBe(
      "https://pod.test/api/media/transcribe"
    );
  });

  it("a browser that cannot record never asks", async () => {
    const fetchSpy = await draw(true, false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
