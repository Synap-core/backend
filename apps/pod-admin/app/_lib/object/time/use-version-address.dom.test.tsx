// @vitest-environment jsdom
/**
 * A version is drawn in place of the document's body: going to one waits
 * while an editor there holds changes not saved, and is at once otherwise.
 */
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { addLeaveHold } from "../content/leave-holds";
import { useVersionAddress } from "./use-version-address";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => window.history.replaceState(null, "", "/"));

function goOf() {
  let go!: ReturnType<typeof useVersionAddress>["go"];
  function Probe() {
    go = useVersionAddress().go;
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return go;
}

it("nothing held: the version at once", () => {
  goOf()({ at: "v1", compare: null });
  expect(window.location.search).toContain("at=v1");
});

it("held: the page stays until it is let go", () => {
  const held: (() => void)[] = [];
  const letGo = addLeaveHold((go) => {
    held.push(go);
    return true;
  });
  try {
    goOf()({ at: "v1", compare: null });
    expect(window.location.search).toBe("");
    expect(held).toHaveLength(1);
    held[0]!();
    expect(window.location.search).toContain("at=v1");
  } finally {
    letGo();
  }
});
