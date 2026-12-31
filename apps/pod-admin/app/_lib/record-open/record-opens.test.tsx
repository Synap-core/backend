// @vitest-environment jsdom
/**
 * What the person opens is remembered, and only that: an object's page or the
 * panel beside it, after it stayed on screen, once per arrival.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { OPEN_DWELL_MS, objectOfPath } from "./opened-object";
import { RecordOpens } from "./record-opens";

const h = vi.hoisted(() => ({
  path: "/home",
  query: "",
  wide: true,
  visibility: "visible" as DocumentVisibilityState,
  mutate: vi.fn((_input: unknown) => Promise.resolve({})),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => h.path,
  useSearchParams: () => new URLSearchParams(h.query),
}));
vi.mock("../../../lib/use-media-query", () => ({
  SM_UP: "sm",
  useMediaQuery: () => h.wide,
}));
vi.mock("../../../lib/trpc", () => {
  const utils = { client: { resourceState: { open: { mutate: h.mutate } } } };
  return { trpc: { useUtils: () => utils } };
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
let root: Root;

async function show(path: string, query = "") {
  h.path = path;
  h.query = query;
  await act(async () => root.render(<RecordOpens />));
}
async function stay(ms = OPEN_DWELL_MS) {
  await act(async () => void vi.advanceTimersByTime(ms));
}
const sent = () => h.mutate.mock.calls.map((c) => c[0]);

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  h.mutate.mockClear();
  h.wide = true;
  h.visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => h.visibility,
  });
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("remembering what a person opens", () => {
  it("records an object's page once, however often it renders", async () => {
    await show(`/open/entity/${A}`);
    expect(sent()).toEqual([]);
    await stay();
    await show(`/open/entity/${A}`, "tab=links");
    await stay();
    expect(sent()).toEqual([{ resourceType: "entity", resourceId: A }]);
  });

  it("records the panel beside a page, and the next object in it", async () => {
    await show("/home", `beside=session:${A}`);
    await stay();
    await show("/home", `beside=track:${B}`);
    await stay();
    expect(sent()).toEqual([
      { resourceType: "session", resourceId: A },
      { resourceType: "track", resourceId: B },
    ]);
  });

  it("records nothing for a pass-through, a list, or a panel too narrow to draw", async () => {
    await show(`/open/document/${A}`);
    await stay(OPEN_DWELL_MS - 1);
    await show("/entities");
    await stay();
    h.wide = false;
    await show("/home", `beside=entity:${A}`);
    await stay();
    expect(sent()).toEqual([]);
  });

  it("waits for a background tab to be looked at", async () => {
    h.visibility = "hidden";
    await show(`/projects/${A}`);
    await stay();
    expect(sent()).toEqual([]);
    h.visibility = "visible";
    await act(
      async () => void document.dispatchEvent(new Event("visibilitychange"))
    );
    expect(sent()).toEqual([{ resourceType: "project", resourceId: A }]);
  });

  it("never records a driven browser", async () => {
    Object.defineProperty(navigator, "webdriver", {
      configurable: true,
      value: true,
    });
    await show(`/open/view/${A}`);
    await stay();
    expect(sent()).toEqual([]);
    Object.defineProperty(navigator, "webdriver", {
      configurable: true,
      value: false,
    });
  });

  it("reports a refused write without throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.mutate.mockRejectedValueOnce(new Error("Resource not found"));
    await show(`/open/entity/${A}`);
    await stay();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("knows each object page, and no other", () => {
    const kinds = (path: string) => objectOfPath(path)?.resourceType ?? null;
    expect(kinds(`/workspaces/${A}`)).toBe("workspace");
    expect(kinds(`/open/workspace/${A}`)).toBe("workspace");
    expect(kinds(`/processes/${A}`)).toBe("playbook");
    expect(objectOfPath(`/projects/${A}/spaces/${B}`)?.resourceId).toBe(B);
    expect(kinds(`/open/proposal/${A}`)).toBeNull();
    expect(kinds(`/open/entity/not-an-id`)).toBeNull();
    expect(kinds(`/projects/${A}/settings`)).toBeNull();
  });

  it("is mounted for every signed-in page", () => {
    expect(
      readFileSync(join(__dirname, "../../providers.tsx"), "utf8")
    ).toContain("{identityId !== null && <RecordOpens />}");
  });
});
