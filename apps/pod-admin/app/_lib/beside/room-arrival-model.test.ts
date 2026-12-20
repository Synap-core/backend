import { describe, expect, it } from "vitest";
import {
  consumeFullScreen,
  lastPage,
  markFullScreen,
  rememberLastPage,
  roomArrivalHref,
  roomOfClick,
  type ArrivalStorage,
} from "./room-arrival-model";
import { openPathForResolved } from "../../open/open-model";
import { roomOfPath } from "./beside-model";

const ID = "6f1c2c1e-0000-4000-8000-0000000000c1";
const ORIGIN = "https://pod.example";

function store(): ArrivalStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const arrive = (
  s: ArrivalStorage,
  over: Partial<{ on: boolean; wide: boolean }> = {}
) =>
  roomArrivalHref({
    storage: s,
    id: ID,
    on: true,
    wide: true,
    home: "/home",
    ...over,
  });

describe("the room's full page goes beside the page it came from", () => {
  it("a kind-less link resolves to the room's own page (covered by arrival)", () => {
    const path = openPathForResolved({
      type: "channel",
      id: ID,
      displayName: null,
      workspaceId: null,
      updatedAt: null,
      openable: true,
    });
    expect(path).toBe(`/open/channel/${ID}`);
    expect(roomOfPath(path!)?.id).toBe(ID);
  });

  it("not asked for full screen: the remembered page with the room beside", () => {
    const s = store();
    rememberLastPage(s, "/sessions?tab=open");
    expect(arrive(s)).toBe(`/sessions?tab=open&beside=channel%3A${ID}`);
  });

  it("no page remembered: Home with the room beside", () => {
    expect(arrive(store())).toBe(`/home?beside=channel%3A${ID}`);
  });

  it("asked for full screen: stays, and the flag is one-shot", () => {
    const s = store();
    markFullScreen(s, "channel", ID);
    expect(arrive(s)).toBeNull();
    expect(s.map.size).toBe(0);
    expect(arrive(s)).toBe(`/home?beside=channel%3A${ID}`);
  });

  it("switched off or narrow: stays, and still consumes the flag", () => {
    expect(arrive(store(), { on: false })).toBeNull();
    expect(arrive(store(), { wide: false })).toBeNull();
    const s = store();
    markFullScreen(s, "channel", ID);
    arrive(s, { wide: false });
    expect(consumeFullScreen(s, "channel", ID)).toBe(false);
  });

  it("never remembers a room or a kind-less address (no loop)", () => {
    const s = store();
    rememberLastPage(s, "/sessions");
    rememberLastPage(s, `/open/channel/${ID}`);
    rememberLastPage(s, `/open/${ID}`);
    rememberLastPage(s, "https://evil.example/x");
    rememberLastPage(s, "//evil.example/x");
    expect(lastPage(s)).toBe("/sessions");
  });
});

describe("a plain click on a room link opens it beside", () => {
  const plain = {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
  };
  const link = (href: string) => ({ href, target: null, download: false });

  it("plain click on a room address: the room's id", () => {
    expect(roomOfClick(plain, link(`/open/channel/${ID}`), ORIGIN)).toBe(ID);
    expect(
      roomOfClick(plain, link(`${ORIGIN}/open/channel/${ID}`), ORIGIN)
    ).toBe(ID);
  });

  it("modifier, handled, new tab, download, other site, other page: the link", () => {
    const room = link(`/open/channel/${ID}`);
    expect(roomOfClick({ ...plain, metaKey: true }, room, ORIGIN)).toBeNull();
    expect(roomOfClick({ ...plain, shiftKey: true }, room, ORIGIN)).toBeNull();
    expect(roomOfClick({ ...plain, button: 1 }, room, ORIGIN)).toBeNull();
    expect(
      roomOfClick({ ...plain, defaultPrevented: true }, room, ORIGIN)
    ).toBeNull();
    expect(
      roomOfClick(plain, { ...room, target: "_blank" }, ORIGIN)
    ).toBeNull();
    expect(roomOfClick(plain, { ...room, download: true }, ORIGIN)).toBeNull();
    expect(
      roomOfClick(plain, link(`https://x.example/open/channel/${ID}`), ORIGIN)
    ).toBeNull();
    expect(roomOfClick(plain, link(`/open/session/${ID}`), ORIGIN)).toBeNull();
    expect(roomOfClick(plain, null, ORIGIN)).toBeNull();
  });
});
