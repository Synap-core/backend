import { describe, expect, it, vi } from "vitest";
import {
  FRAME_OPEN_KINDS,
  FRAME_OPEN_SLUG_KINDS,
} from "@synap-core/types/cell-bridge";
import {
  FRAME_BESIDE_KINDS,
  handleFrameConnectSource,
  handleFrameLink,
  handleFrameOpen,
  type FrameLinkEnv,
} from "./html-frame-links";
import {
  BESIDE_KINDS,
  PAGE_FIRST_KINDS,
  besideTarget,
  opensBeside,
} from "../../beside/beside-model";

const POD = "https://pod.example.live";
const CONSOLE = "https://pod-admin.example.live";
const FRAME = { id: "the-frame" };
const OTHER = { id: "some-other-window" };

function env(over: Partial<FrameLinkEnv> = {}) {
  const calls: string[] = [];
  const e: FrameLinkEnv = {
    ownOrigins: () => [CONSOLE, POD],
    activated: () => true,
    currentPath: () => "/workspaces/w1?tab=home",
    here: (href) => calls.push(`here ${href}`),
    newTab: (href) => calls.push(`tab ${href}`),
    confirmExternal: (l) => calls.push(`ask ${l.host} ${l.href}`),
    ...over,
  };
  return { e, calls };
}
const link = (href: string, newTab = false) => ({
  type: "synap:navigate",
  href,
  newTab,
});

describe("handleFrameLink — only THIS frame can ask the reader's browser to go somewhere", () => {
  it("a console object door opens in the reader's own tab", () => {
    const { e, calls } = env();
    const done = handleFrameLink(
      { source: FRAME, data: link(`${POD}/open/abc`) },
      FRAME,
      e
    );
    expect(done).toEqual({ action: "here", href: `${POD}/open/abc` });
    expect(calls).toEqual([`here ${POD}/open/abc`]);
  });

  it("an outside link opens nothing on the page's word: the console asks, naming the host, with the query and fragment cut (H2)", () => {
    const { e, calls } = env();
    const done = handleFrameLink(
      {
        source: FRAME,
        data: link("https://evil.example/a?d=%7B%22secret%22%7D#more"),
      },
      FRAME,
      e
    );
    expect(done).toEqual({
      action: "external",
      href: "https://evil.example/a",
      host: "evil.example",
    });
    expect(calls).toEqual(["ask evil.example https://evil.example/a"]);
  });

  it("a message from any other window is not the frame asking", () => {
    const { e, calls } = env();
    expect(
      handleFrameLink(
        { source: OTHER, data: link(`${POD}/open/abc`) },
        FRAME,
        e
      )
    ).toBeNull();
    expect(
      handleFrameLink({ source: null, data: link(`${POD}/open/abc`) }, FRAME, e)
    ).toBeNull();
    expect(calls).toEqual([]);
  });

  it("with no frame mounted, nothing can match (a null source never equals a missing window)", () => {
    const { e, calls } = env();
    expect(
      handleFrameLink({ source: null, data: link(`${POD}/open/a`) }, null, e)
    ).toBeNull();
    expect(
      handleFrameLink(
        { source: undefined, data: link(`${POD}/open/a`) },
        undefined,
        e
      )
    ).toBeNull();
    expect(calls).toEqual([]);
  });

  it("a malformed or dangerous link from the frame is dropped, not followed", () => {
    for (const href of [
      "javascript:alert(1)",
      "data:text/html,x",
      "https://pod.example.live@evil.example/open/a",
      "/open/a",
    ]) {
      const { e, calls } = env();
      expect(
        handleFrameLink({ source: FRAME, data: link(href) }, FRAME, e)
      ).toBeNull();
      expect(calls).toEqual([]);
    }
  });

  it("no recent activation: the page cannot open anything by posting the message on its own", () => {
    const { e, calls } = env({ activated: () => false });
    const done = handleFrameLink(
      { source: FRAME, data: link("https://example.com/a") },
      FRAME,
      e
    );
    expect(done).toEqual({ action: "ignore", reason: "not-activated" });
    handleFrameLink({ source: FRAME, data: link(`${POD}/open/a`) }, FRAME, e);
    expect(calls).toEqual([]);
  });

  it("an unknown activation still lets a console door open here, and opens no tab", () => {
    const { e, calls } = env({ activated: () => null });
    handleFrameLink({ source: FRAME, data: link(`${POD}/open/a`) }, FRAME, e);
    handleFrameLink(
      { source: FRAME, data: link("https://example.com/a") },
      FRAME,
      e
    );
    expect(calls).toEqual([`here ${POD}/open/a`]);
  });

  it("a console with no pod address knows only its own origin", () => {
    const { e, calls } = env({ ownOrigins: () => [CONSOLE] });
    handleFrameLink({ source: FRAME, data: link(`${POD}/open/a`) }, FRAME, e);
    handleFrameLink(
      { source: FRAME, data: link(`${CONSOLE}/open/a`) },
      FRAME,
      e
    );
    expect(calls).toEqual([
      `ask pod.example.live ${POD}/open/a`,
      `here ${CONSOLE}/open/a`,
    ]);
  });
});

describe("handleFrameOpen — a page asks to open an object, the console decides where", () => {
  const ID = "44444444-4444-4444-8444-444444444444";
  const open = (objectKind: string, objectId = ID, extra = {}) => ({
    type: "synap:surface:open",
    surface: { kind: "object", objectKind, objectId, ...extra },
  });

  it("opens the object's console page in the reader's own tab", () => {
    const { e, calls } = env();
    const done = handleFrameOpen(
      { source: FRAME, data: open("session") },
      FRAME,
      e
    );
    expect(done).toEqual({ action: "here", href: `/open/session/${ID}` });
    expect(calls).toEqual([`here /open/session/${ID}`]);
  });

  it("a saved view a frame opens (a dashboard tile it cannot draw) lands on the view's console page", () => {
    const { e, calls } = env();
    const done = handleFrameOpen(
      { source: FRAME, data: open("view") },
      FRAME,
      e
    );
    expect(done).toEqual({ action: "here", href: `/open/view/${ID}` });
    expect(calls).toEqual([`here /open/view/${ID}`]);
  });

  it("a space map opens a space on /open/workspace (a pod admin goes on to the space's page, a member gets its map)", () => {
    const { e, calls } = env();
    const done = handleFrameOpen(
      { source: FRAME, data: open("workspace") },
      FRAME,
      e
    );
    expect(done).toEqual({ action: "here", href: `/open/workspace/${ID}` });
    expect(calls).toEqual([`here /open/workspace/${ID}`]);
  });

  it("inside a project, a goal a cell opens opens in the project; anything else keeps its own page", () => {
    const PROJECT = "55555555-5555-4555-8555-555555555555";
    const inProject = env({ project: PROJECT });
    expect(
      handleFrameOpen(
        { source: FRAME, data: open("track") },
        FRAME,
        inProject.e
      )
    ).toEqual({ action: "here", href: `/projects/${PROJECT}/goals/${ID}` });
    handleFrameOpen(
      { source: FRAME, data: open("session") },
      FRAME,
      inProject.e
    );
    expect(inProject.calls).toEqual([
      `here /projects/${PROJECT}/goals/${ID}`,
      `here /open/session/${ID}`,
    ]);
    // Outside a project the goal's own page, as before.
    const outside = env();
    handleFrameOpen({ source: FRAME, data: open("track") }, FRAME, outside.e);
    expect(outside.calls).toEqual([`here /open/track/${ID}`]);
  });

  it("every kind a page may open has a console page (none is a dead door)", () => {
    for (const kind of FRAME_OPEN_KINDS) {
      const { e, calls } = env();
      const done = handleFrameOpen(
        { source: FRAME, data: open(kind) },
        FRAME,
        e
      );
      expect(done?.action, kind).toBe("here");
      // A console page, never an app link drawn in the reader's tab.
      expect(calls, kind).toEqual([
        expect.stringMatching(/^here \/(open\/[a-z]+|proposal)\//),
      ]);
    }
  });

  it("a kind's page opens by its slug on the Kinds page (frame contract 39)", () => {
    expect(FRAME_OPEN_SLUG_KINDS).toEqual(["kind"]);
    const { e, calls } = env();
    const done = handleFrameOpen(
      {
        source: FRAME,
        data: {
          type: "synap:surface:open",
          surface: { kind: "object", objectKind: "kind", objectId: "deal" },
        },
      },
      FRAME,
      e
    );
    expect(done?.action).toBe("here");
    expect(calls).toEqual(["here /kinds/deal"]);
    // The process kind has the console's own list page: Processes (the
    // Engine river's "started by hand, not by an automation" line, 18 Dec 2026).
    const processes = env();
    expect(
      handleFrameOpen(
        {
          source: FRAME,
          data: {
            type: "synap:surface:open",
            surface: {
              kind: "object",
              objectKind: "kind",
              objectId: "playbook",
            },
          },
        },
        FRAME,
        processes.e
      )?.action
    ).toBe("here");
    expect(processes.calls).toEqual(["here /processes"]);
    // A slug that is not one opens nothing.
    const bad = env();
    expect(
      handleFrameOpen(
        {
          source: FRAME,
          data: {
            type: "synap:surface:open",
            surface: { kind: "object", objectKind: "kind", objectId: "../x" },
          },
        },
        FRAME,
        bad.e
      )
    ).toBeNull();
    expect(bad.calls).toEqual([]);
  });

  it("the page names the object, never the address: a url it adds is not followed", () => {
    const { e, calls } = env();
    handleFrameOpen(
      {
        source: FRAME,
        data: open("entity", ID, { url: "https://evil.example/" }),
      },
      FRAME,
      e
    );
    expect(calls).toEqual([`here /open/entity/${ID}`]);
  });

  it("only THIS frame may ask, and only for a kind and a uuid", () => {
    const { e, calls } = env();
    expect(
      handleFrameOpen({ source: OTHER, data: open("session") }, FRAME, e)
    ).toBe(null);
    expect(
      handleFrameOpen({ source: FRAME, data: open("session") }, null, e)
    ).toBe(null);
    // A kind no frame opens (a Settings section is the console's own door).
    // An agent's page IS one from frame contract 50: the room opens the
    // agent that answered (see "a run or an agent opens its page").
    expect(
      handleFrameOpen({ source: FRAME, data: open("settings") }, FRAME, e)
    ).toBe(null);
    expect(
      handleFrameOpen(
        { source: FRAME, data: open("session", "../x") },
        FRAME,
        e
      )
    ).toBe(null);
    expect(calls).toEqual([]);
  });

  it("a run or an agent opens its page (frame contract 50: the room's run summary and the agent that answered)", () => {
    for (const kind of ["run", "agent"] as const) {
      const { e, calls } = env();
      expect(
        handleFrameOpen({ source: FRAME, data: open(kind) }, FRAME, e)?.action
      ).toBe("here");
      expect(calls).toEqual([`here /open/${kind}/${ID}`]);
    }
  });

  it("no recent activation: a page cannot move the reader on its own", () => {
    const { e, calls } = env({ activated: () => false });
    expect(
      handleFrameOpen({ source: FRAME, data: open("session") }, FRAME, e)
    ).toEqual({ action: "ignore", reason: "not-activated" });
    expect(calls).toEqual([]);
  });

  describe("beside the page (the beside host's `beside`)", () => {
    // The real host decision, minus the window: on, wide, listed kind.
    const host = (on: boolean, calls: string[]) =>
      function beside(kind: string, id: string, asked?: boolean): boolean {
        const target = besideTarget(kind, id);
        if (!opensBeside(target, on, true, asked)) return false;
        calls.push(`beside ${kind}:${id}`);
        return true;
      };

    // The beside kinds a frame may name (`FRAME_OPEN_KINDS`). A room
    // (`channel`) opens beside from the console's own doors, not yet from a
    // frame: the frame contract does not list it (checked below).
    // A document and a view wait to be asked (below).
    const frameBesideKinds = BESIDE_KINDS.filter(
      (kind) =>
        (FRAME_OPEN_KINDS as readonly string[]).includes(kind) &&
        !PAGE_FIRST_KINDS.includes(kind)
    );

    it("a listed kind opens beside, and the page stays where it is", () => {
      expect(frameBesideKinds.length).toBeGreaterThan(0);
      for (const kind of frameBesideKinds) {
        const { e, calls } = env();
        e.beside = host(true, calls);
        const done = handleFrameOpen(
          { source: FRAME, data: open(kind) },
          FRAME,
          e
        );
        expect(done?.action, kind).toBe("beside");
        expect(calls, kind).toEqual([`beside ${kind}:${ID}`]);
      }
    });

    it("a room a frame names (frame contract 39: the palette's channel hits) opens beside", () => {
      const { e, calls } = env();
      e.beside = host(true, calls);
      const done = handleFrameOpen(
        { source: FRAME, data: open("channel") },
        FRAME,
        e
      );
      expect(done?.action).toBe("beside");
      expect(calls).toEqual([`beside channel:${ID}`]);
    });

    it("a document, a view or a space still opens as its page", () => {
      for (const kind of ["document", "view", "workspace"]) {
        const { e, calls } = env();
        e.beside = host(true, calls);
        const done = handleFrameOpen(
          { source: FRAME, data: open(kind) },
          FRAME,
          e
        );
        expect(done, kind).toEqual({
          action: "here",
          href: `/open/${kind}/${ID}`,
        });
        expect(calls, kind).toEqual([`here /open/${kind}/${ID}`]);
      }
    });

    it("a document or a view asked for beside (`placement: side`, frame contract 64) opens beside", () => {
      for (const kind of ["document", "view"]) {
        const { e, calls } = env();
        e.beside = host(true, calls);
        const data = {
          type: "synap:surface:open",
          surface: {
            kind: "object",
            objectKind: kind,
            objectId: ID,
            placement: "side",
          },
        };
        const done = handleFrameOpen({ source: FRAME, data }, FRAME, e);
        expect(done?.action, kind).toBe("beside");
        expect(calls, kind).toEqual([`beside ${kind}:${ID}`]);
      }
    });

    it("a frame is told the panel's own kinds it may name, documents and views among them", () => {
      expect(FRAME_BESIDE_KINDS).toEqual([
        "entity",
        "session",
        "track",
        "playbook",
        "channel",
        "document",
        "view",
      ]);
    });

    it("switched off, the page opens as before", () => {
      const { e, calls } = env();
      e.beside = host(false, calls);
      handleFrameOpen({ source: FRAME, data: open("session") }, FRAME, e);
      expect(calls).toEqual([`here /open/session/${ID}`]);
    });

    it("no recent activation: nothing opens beside either", () => {
      const { e, calls } = env({ activated: () => false });
      e.beside = host(true, calls);
      expect(
        handleFrameOpen({ source: FRAME, data: open("session") }, FRAME, e)
      ).toEqual({ action: "ignore", reason: "not-activated" });
      expect(calls).toEqual([]);
    });
  });

  it("a link message is not an open, and an open is not a link", () => {
    const { e, calls } = env();
    expect(
      handleFrameOpen(
        { source: FRAME, data: link(`${POD}/open/abc`) },
        FRAME,
        e
      )
    ).toBe(null);
    expect(
      handleFrameLink({ source: FRAME, data: open("session") }, FRAME, e)
    ).toBe(null);
    expect(calls).toEqual([]);
  });
});

describe("a frame's link to a room opens it beside first (founder, 19 Dec 2026)", () => {
  const ROOM = "6f1c2c1e-0000-4000-8000-0000000000c1";
  const ENTITY = "6f1c2c1e-0000-4000-8000-0000000000e1";
  const besideEnv = (answer: boolean) => {
    const opened: string[] = [];
    const made = env({
      beside: (kind, id) => {
        opened.push(`${kind}:${id}`);
        return answer;
      },
    });
    return { ...made, opened };
  };

  it("a plain click on `/open/channel/<id>` opens the room beside the page", () => {
    const { e, calls, opened } = besideEnv(true);
    const done = handleFrameLink(
      { source: FRAME, data: link(`${POD}/open/channel/${ROOM}`) },
      FRAME,
      e
    );
    expect(done).toEqual({
      action: "beside",
      kind: "channel",
      id: ROOM,
      href: `${POD}/open/channel/${ROOM}`,
    });
    expect(opened).toEqual([`channel:${ROOM}`]);
    expect(calls).toEqual([]);
  });

  it("the panel does not open (switched off, a phone): the room's page", () => {
    const { e, calls, opened } = besideEnv(false);
    handleFrameLink(
      { source: FRAME, data: link(`${CONSOLE}/open/channel/${ROOM}`) },
      FRAME,
      e
    );
    expect(opened).toEqual([`channel:${ROOM}`]);
    expect(calls).toEqual([`here ${CONSOLE}/open/channel/${ROOM}`]);
  });

  it("a new tab asked for (a modifier, a middle click) stays a new tab", () => {
    const { e, calls, opened } = besideEnv(true);
    handleFrameLink(
      { source: FRAME, data: link(`${POD}/open/channel/${ROOM}`, true) },
      FRAME,
      e
    );
    expect(opened).toEqual([]);
    expect(calls).toEqual([`tab ${POD}/open/channel/${ROOM}`]);
  });

  it("any other object's page is followed as before", () => {
    const { e, calls, opened } = besideEnv(true);
    handleFrameLink(
      { source: FRAME, data: link(`${POD}/open/entity/${ENTITY}`) },
      FRAME,
      e
    );
    expect(opened).toEqual([]);
    expect(calls).toEqual([`here ${POD}/open/entity/${ENTITY}`]);
  });

  it("outside a beside host the room's page opens", () => {
    const { e, calls } = env();
    handleFrameLink(
      { source: FRAME, data: link(`${POD}/open/channel/${ROOM}`) },
      FRAME,
      e
    );
    expect(calls).toEqual([`here ${POD}/open/channel/${ROOM}`]);
  });
});

describe("a page that links to its own object goes to the normal version, never to itself again", () => {
  const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
  const OTHER_GOAL = "1e03ca98-861c-476c-90fd-a021ee751499";
  const own = () => {
    const toNormal = vi.fn();
    const beside = vi.fn(() => true);
    const { e, calls } = env({
      ownObject: { id: GOAL, toNormal },
      beside,
      project: "p1",
    });
    return { e, calls, toNormal, beside };
  };
  const open = (objectId: string) => ({
    type: "synap:surface:open",
    surface: { kind: "object", objectKind: "track", objectId },
  });

  it("an open intent and a plain link both show it in place", () => {
    const { e, calls, toNormal, beside } = own();
    handleFrameOpen({ source: FRAME, data: open(GOAL) }, FRAME, e);
    for (const path of [
      `/open/track/${GOAL}`,
      `/open/${GOAL}`,
      `/projects/p1/goals/${GOAL}`,
    ]) {
      handleFrameLink({ source: FRAME, data: link(CONSOLE + path) }, FRAME, e);
    }
    expect(toNormal).toHaveBeenCalledTimes(4);
    expect(calls).toEqual([]);
    expect(beside).not.toHaveBeenCalled();
  });

  it("a link to a part or a surface of the same object opens that", () => {
    const { e, calls, toNormal } = own();
    const hrefs = [`surface=${OTHER_GOAL}`, "tab=history"].map(
      (part) => `${POD}/open/track/${GOAL}?${part}`
    );
    for (const href of hrefs)
      handleFrameLink({ source: FRAME, data: link(href) }, FRAME, e);
    expect(toNormal).not.toHaveBeenCalled();
    expect(calls).toEqual(hrefs.map((href) => `here ${href}`));
  });

  it("a new tab opens on it, on the console's address (the pod's drops the query)", () => {
    const { e, calls, toNormal } = own();
    handleFrameLink(
      { source: FRAME, data: link(`${POD}/open/track/${GOAL}`, true) },
      FRAME,
      e
    );
    expect(calls).toEqual([`tab ${CONSOLE}/open/track/${GOAL}?version=normal`]);
    expect(toNormal).not.toHaveBeenCalled();
  });

  it("another goal opens as before; nothing runs while the reader did not act", () => {
    const { e, toNormal, beside } = own();
    handleFrameOpen({ source: FRAME, data: open(OTHER_GOAL) }, FRAME, e);
    expect(beside).toHaveBeenCalledWith("track", OTHER_GOAL, false);
    handleFrameOpen({ source: FRAME, data: open(GOAL) }, FRAME, {
      ...e,
      activated: () => false,
    });
    expect(toNormal).not.toHaveBeenCalled();
  });
});

describe("handleFrameConnectSource: a page asks to connect a source, the console decides where", () => {
  const ask = (surface: Record<string, unknown>) => ({
    type: "synap:surface:open",
    surface: { kind: "connect-source", ...surface },
  });

  it("opens Add a source on that service, and comes back to this page", () => {
    const { e, calls } = env();
    const done = handleFrameConnectSource(
      {
        source: FRAME,
        data: ask({ sourceKind: "record.playlist", provider: "acme-music" }),
      },
      FRAME,
      e
    );
    const url = new URL((done as { href: string }).href, CONSOLE);
    expect(url.pathname).toBe("/sources/add");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      intent: "record.playlist",
      step: "service",
      service: "acme-music",
      return: "/workspaces/w1?tab=home",
    });
    expect(calls).toHaveLength(1);
  });

  it("with no service named, what brings that kind", () => {
    const { e, calls } = env();
    handleFrameConnectSource(
      { source: FRAME, data: ask({ sourceKind: "record.playlist" }) },
      FRAME,
      e
    );
    expect(calls).toEqual([
      "here /sources/add?intent=record.playlist&return=%2Fworkspaces%2Fw1%3Ftab%3Dhome",
    ]);
  });

  it("another window, or no act of the reader: nothing opens", () => {
    const data = ask({ sourceKind: "record.playlist" });
    const other = env();
    expect(
      handleFrameConnectSource({ source: OTHER, data }, FRAME, other.e)
    ).toBeNull();
    const idle = env({ activated: () => false });
    expect(
      handleFrameConnectSource({ source: FRAME, data }, FRAME, idle.e)
    ).toEqual({ action: "ignore", reason: "not-activated" });
    expect([...other.calls, ...idle.calls]).toEqual([]);
  });
});
