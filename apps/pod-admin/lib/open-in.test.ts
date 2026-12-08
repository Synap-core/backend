import { describe, expect, it } from "vitest";
import {
  openIn,
  placeExit,
  BROWSER_SETTINGS_SECTIONS,
  ACCOUNT_PAGES,
  MOBILE_FALLBACK,
  PHONE_UNAVAILABLE_NOTE,
  objectWebAlternative,
  publisherExit,
  joinedDoors,
} from "./open-in";

const ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("openIn — web-hosted objects", () => {
  it("routes proposals to pod-admin's own review surface", () => {
    const exit = openIn({ kind: "object", objectKind: "proposal", id: ID });
    expect(exit).toEqual({ href: `/proposal/${ID}`, isDesktopLink: false });
  });

  it.each([
    "entity",
    "view",
    "automation",
    "session",
    "playbook",
    "run",
    "capability",
    "agent",
    "document",
    "channel",
    "skill",
    "tool",
  ])("hosts %s on /open", (objectKind) => {
    const exit = openIn({ kind: "object", objectKind, id: ID });
    expect(exit.href).toBe(`/open/${objectKind}/${ID}`);
    expect(exit.isDesktopLink).toBe(false);
  });

  it("a run's address params ride on its web page", () => {
    const exit = openIn({
      kind: "object",
      objectKind: "run",
      id: ID,
      params: { flowType: "playbook" },
    });
    expect(exit).toEqual({
      href: `/open/run/${ID}?flowType=playbook`,
      isDesktopLink: false,
    });
  });

  it.each(["automation", "session", "playbook", "capability", "agent"])(
    "objectInApp still reaches the desktop app for hosted %s",
    (objectKind) => {
      const exit = openIn({ kind: "objectInApp", objectKind, id: ID });
      expect(exit.href).toBe(`synap://open/${objectKind}/${ID}`);
      expect(exit.isDesktopLink).toBe(true);
      expect(exit.fallback).toBeDefined();
    }
  );
});

describe("openIn — desktop links always carry a fallback", () => {
  it.each(["workspace"])(
    "%s bounces to the desktop app with a download fallback",
    (objectKind) => {
      const exit = openIn({ kind: "object", objectKind, id: ID });
      expect(exit.href).toBe(`synap://open/${objectKind}/${ID}`);
      expect(exit.isDesktopLink).toBe(true);
      expect(exit.fallback?.href).toContain("/download/browser");
    }
  );

  it("a project is hosted (lane G2): its link opens its page on its Home", () => {
    const exit = openIn({ kind: "object", objectKind: "project", id: ID });
    expect(exit).toEqual({ href: `/open/project/${ID}`, isDesktopLink: false });
    // "Open in app" still reaches the desktop app.
    expect(
      openIn({ kind: "objectInApp", objectKind: "project", id: ID }).href
    ).toBe(`synap://open/project/${ID}`);
  });

  it("a cell is hosted: its web page runs it, addressed by its key", () => {
    const exit = openIn({
      kind: "object",
      objectKind: "cell",
      id: "cell:synap-renderers:board",
    });
    expect(exit.isDesktopLink).toBe(false);
    expect(exit.href).toContain("/open/cell/cell%3Asynap-renderers%3Aboard");
  });

  it("never returns a desktop link without a fallback", () => {
    const targets = [
      ...BROWSER_SETTINGS_SECTIONS.map(
        (section) => ({ kind: "settings", section }) as const
      ),
      { kind: "app", appId: "marketplace" } as const,
      { kind: "object", objectKind: "workspace", id: ID } as const,
    ];
    for (const target of targets) {
      const exit = openIn(target);
      expect(exit.isDesktopLink).toBe(true);
      expect(exit.fallback).toBeDefined();
    }
  });
});

describe("openIn — settings sections", () => {
  it("uses the app grammar whose receiver reads route[0]", () => {
    expect(openIn({ kind: "settings", section: "vault" }).href).toBe(
      "synap://open/app/settings/vault"
    );
  });
});

describe("openIn — landing surfaces are plain https", () => {
  it.each(ACCOUNT_PAGES)("account/%s is a web URL", (page) => {
    const exit = openIn({ kind: "account", page });
    expect(exit.isDesktopLink).toBe(false);
    expect(exit.href).toMatch(/^https?:\/\/.+\/account\//);
  });

  it("guides resolve under /guides", () => {
    expect(openIn({ kind: "guide", slug: "connectors" }).href).toMatch(
      /\/guides\/connectors$/
    );
  });
});

describe("openIn — injection safety", () => {
  it("encodes ids so a crafted id cannot escape the path", () => {
    const exit = openIn({
      kind: "object",
      objectKind: "workspace",
      id: "../../evil?x=1",
    });
    expect(exit.href).toBe("synap://open/workspace/..%2F..%2Fevil%3Fx%3D1");
  });
});

describe("openIn — objectInApp", () => {
  it("forces the desktop link even for a kind pod-admin hosts on the web", () => {
    // `/proposal/[id]` IS the web renderer; asking for `kind: "object"` there
    // would hand back the page the reader is already looking at.
    const web = openIn({ kind: "object", objectKind: "proposal", id: ID });
    const app = openIn({ kind: "objectInApp", objectKind: "proposal", id: ID });
    expect(web.href).toBe(`/proposal/${ID}`);
    expect(app.href).toBe(`synap://open/proposal/${ID}`);
    expect(app.fallback).toBeDefined();
  });

  it("carries the object's address params (a run's flowType)", () => {
    const exit = openIn({
      kind: "objectInApp",
      objectKind: "run",
      id: ID,
      params: { flowType: "playbook" },
    });
    expect(exit.href).toBe(`synap://open/run/${ID}?flowType=playbook`);
    expect(exit.fallback).toBeDefined();
  });
});

describe("openIn — a viewed object hands off with its view", () => {
  it("a session's Intake Room bounces to the apps with ?view=room", () => {
    // The web page draws the plain session; serving it for `view: "room"`
    // would silently drop the reading the link asked for.
    const exit = openIn({
      kind: "object",
      objectKind: "session",
      id: ID,
      view: "room",
    });
    expect(exit.href).toBe(`synap://open/session/${ID}?view=room`);
    expect(exit.isDesktopLink).toBe(true);
    expect(exit.fallback).toBeDefined();
  });

  it("without a view the session stays on the web", () => {
    expect(openIn({ kind: "object", objectKind: "session", id: ID }).href).toBe(
      `/open/session/${ID}`
    );
  });
});

describe("placeExit — the device decides what a hand-off shows", () => {
  it("off a phone keeps the desktop link alone, its download held for a failed open", () => {
    const exit = openIn({ kind: "settings", section: "vault" });
    for (const role of ["admin", "member"] as const) {
      expect(placeExit(exit, false, role)).toEqual({
        href: "synap://open/app/settings/vault",
        isDesktopLink: true,
        ifNotOpened: exit.fallback,
      });
    }
    expect(exit.fallback?.href).toContain("/download/browser");
  });

  it("leaves web exits untouched off a phone", () => {
    const exit = openIn({ kind: "guide", slug: "quickstart" });
    expect(placeExit(exit, false, "admin")).toBe(exit);
  });

  it("leaves web exits untouched on a phone", () => {
    const exit = openIn({ kind: "object", objectKind: "proposal", id: ID });
    expect(placeExit(exit, true, "member")).toBe(exit);
    const account = openIn({ kind: "account", page: "billing" });
    expect(placeExit(account, true, "member")).toBe(account);
  });

  it.each(["playbook", "session", "automation", "owed", "agent"])(
    "keeps the link for %s, which the mobile app opens, with the mobile hatch",
    (objectKind) => {
      const placed = placeExit(
        openIn({ kind: "objectInApp", objectKind, id: ID }),
        true,
        "member"
      );
      expect(placed.href).toBe(`synap://open/${objectKind}/${ID}`);
      expect(placed.fallback).toEqual(MOBILE_FALLBACK);
      expect(placed.fallback?.href).toContain("/download/relay");
      expect(placed.unavailable).toBeUndefined();
    }
  );

  it("keeps the Intake Room link on a phone (Relay routes session?view=room)", () => {
    const placed = placeExit(
      openIn({ kind: "object", objectKind: "session", id: ID, view: "room" }),
      true,
      "admin"
    );
    expect(placed.href).toBe(`synap://open/session/${ID}?view=room`);
    expect(placed.fallback).toEqual(MOBILE_FALLBACK);
    expect(placed.web).toBeUndefined();
  });

  describe("an agent opens in the mobile app (keyed by its agent user id)", () => {
    const exit = openIn({ kind: "objectInApp", objectKind: "agent", id: ID });

    it("an admin also gets the agent's console page as a second way in", () => {
      const placed = placeExit(exit, true, "admin");
      expect(placed.href).toBe(`synap://open/agent/${ID}`);
      expect(placed.fallback).toEqual(MOBILE_FALLBACK);
      expect(placed.web).toEqual({
        href: `/agents/${ID}`,
        label: "See this agent here",
      });
      expect(placed.unavailable).toBeUndefined();
    });

    it("a member gets the mobile link and no admin page", () => {
      const placed = placeExit(exit, true, "member");
      expect(placed.href).toBe(`synap://open/agent/${ID}`);
      expect(placed.fallback).toEqual(MOBILE_FALLBACK);
      expect(placed.web).toBeUndefined();
    });

    it("the desktop keeps the desktop link, its hatch only for a failed open", () => {
      const placed = placeExit(exit, false, "admin");
      expect(placed.href).toBe(`synap://open/agent/${ID}`);
      expect(placed.fallback).toBeUndefined();
      expect(placed.ifNotOpened?.href).toContain("/download/browser");
      expect(placed.web).toBeUndefined();
    });
  });

  it.each([
    ["vault", "/my-vault", "My vault"],
    ["connectors", "/sources", "Sources"],
    ["ai-governance", "/intelligence", "Intelligence"],
    ["developer", "/keys", "Keys"],
    ["pod", "/members", "Members"],
    ["extensions", "/marketplace", "Marketplace"],
  ] as const)(
    "settings/%s is unavailable on a phone and points an admin at %s",
    (section, href, label) => {
      const placed = placeExit(
        openIn({ kind: "settings", section }),
        true,
        "admin"
      );
      expect(placed.href).toBeNull();
      expect(placed.fallback).toBeUndefined();
      expect(placed.unavailable?.note).toBe(PHONE_UNAVAILABLE_NOTE);
      expect(placed.unavailable?.web).toEqual({ href, label });
    }
  );

  describe("a member is never pointed at an admin page", () => {
    it("settings/developer: the plain note, no Keys link", () => {
      const placed = placeExit(
        openIn({ kind: "settings", section: "developer" }),
        true,
        "member"
      );
      expect(placed.href).toBeNull();
      expect(placed.unavailable).toEqual({ note: PHONE_UNAVAILABLE_NOTE });
    });

    it("settings/vault: their own vault, a member page", () => {
      const placed = placeExit(
        openIn({ kind: "settings", section: "vault" }),
        true,
        "member"
      );
      expect(placed.unavailable).toEqual({
        note: PHONE_UNAVAILABLE_NOTE,
        web: { href: "/my-vault", label: "My vault" },
      });
    });

    it.each([["connectors"], ["ai-governance"]] as const)(
      "settings/%s: the plain note",
      (section) => {
        const placed = placeExit(
          openIn({ kind: "settings", section }),
          true,
          "member"
        );
        expect(placed.unavailable).toEqual({ note: PHONE_UNAVAILABLE_NOTE });
      }
    );

    // Members and Marketplace are member pages since Lane M (read-only
    // Members; a member's install is a request): the note links them.
    it.each([
      ["pod", "/members", "Members"],
      ["extensions", "/marketplace", "Marketplace"],
    ] as const)(
      "settings/%s: the note and %s, a member page",
      (section, href, label) => {
        const placed = placeExit(
          openIn({ kind: "settings", section }),
          true,
          "member"
        );
        expect(placed.unavailable).toEqual({
          note: PHONE_UNAVAILABLE_NOTE,
          web: { href, label },
        });
      }
    );

    it("a space: the plain note (its console page stays admin)", () => {
      const placed = placeExit(
        openIn({ kind: "object", objectKind: "workspace", id: ID }),
        true,
        "member"
      );
      expect(placed.href).toBeNull();
      expect(placed.unavailable).toEqual({ note: PHONE_UNAVAILABLE_NOTE });
    });

    it("the Marketplace app: the note and the Marketplace, a member page", () => {
      const placed = placeExit(
        openIn({ kind: "app", appId: "marketplace" }),
        true,
        "member"
      );
      expect(placed.href).toBeNull();
      expect(placed.unavailable?.web?.href).toBe("/marketplace");
    });
  });

  it("a desktop app a console page covers points an admin at that page on a phone", () => {
    const placed = placeExit(
      openIn({ kind: "app", appId: "marketplace" }),
      true,
      "admin"
    );
    expect(placed.href).toBeNull();
    expect(placed.unavailable?.web?.href).toBe("/marketplace");
  });

  it("a space is unavailable on a phone and points an admin at its console page", () => {
    const placed = placeExit(
      openIn({ kind: "object", objectKind: "workspace", id: ID }),
      true,
      "admin"
    );
    expect(placed.href).toBeNull();
    expect(placed.unavailable?.web).toEqual({
      href: `/workspaces/${ID}`,
      label: "See this space here",
    });
  });

  it.each([
    ["a desktop app", { kind: "app", appId: "data" }],
    [
      "a Settings section with no web twin",
      { kind: "settings", section: "subscription" },
    ],
  ] as const)(
    "%s on a phone is a plain 'open on your computer' note",
    (_label, target) => {
      const placed = placeExit(openIn(target), true, "admin");
      expect(placed.href).toBeNull();
      expect(placed.unavailable).toEqual({ note: PHONE_UNAVAILABLE_NOTE });
    }
  );

  it("an app exit carries its query as the app's props, and none without one", () => {
    expect(openIn({ kind: "app", appId: "data" }).href).toBe(
      "synap://open/app/data"
    );
    const exit = openIn({
      kind: "app",
      appId: "data",
      query: { tab: "profiles", kindSlugs: "contact" },
    });
    expect(exit.href).toBe(
      "synap://open/app/data?tab=profiles&kindSlugs=contact"
    );
    expect(exit.isDesktopLink).toBe(true);
    expect(exit.fallback?.href).toMatch(/\/download\/browser$/);
    // A phone is still told to open it on the computer, query or not.
    const placed = placeExit(exit, true, "admin");
    expect(placed.href).toBeNull();
    expect(placed.unavailable).toEqual({ note: PHONE_UNAVAILABLE_NOTE });
  });

  it("never hands a phone a desktop-app link or the desktop install hatch", () => {
    const targets = [
      ...BROWSER_SETTINGS_SECTIONS.map(
        (section) => ({ kind: "settings", section }) as const
      ),
      { kind: "app", appId: "data" } as const,
      ...["workspace", "channel", "cell", "capability", "skill", "view"].map(
        (objectKind) => ({ kind: "objectInApp", objectKind, id: ID }) as const
      ),
    ];
    for (const target of targets) {
      for (const role of ["admin", "member"] as const) {
        const placed = placeExit(openIn(target), true, role);
        expect(placed.href).toBeNull();
        expect(placed.fallback).toBeUndefined();
        expect(placed.ifNotOpened).toBeUndefined();
      }
    }
  });
});

describe("objectWebAlternative — an object's console page, for this viewer", () => {
  it("offers an admin a space's and an agent's page", () => {
    expect(objectWebAlternative("workspace", ID, "admin")?.href).toBe(
      `/workspaces/${ID}`
    );
    expect(objectWebAlternative("agent", ID, "admin")?.href).toBe(
      `/agents/${ID}`
    );
  });

  it("offers a member neither (both pages are pod-admin only)", () => {
    expect(objectWebAlternative("workspace", ID, "member")).toBeUndefined();
    expect(objectWebAlternative("agent", ID, "member")).toBeUndefined();
  });

  it("a Settings section's link points at the console page that does its job", () => {
    expect(objectWebAlternative("settings", "developer", "admin")).toEqual({
      href: "/keys",
      label: "Keys",
    });
    expect(objectWebAlternative("settings", "vault", "member")).toEqual({
      href: "/my-vault",
      label: "My vault",
    });
    expect(
      objectWebAlternative("settings", "subscription", "admin")
    ).toBeUndefined();
  });

  it("is nothing for a kind with no console page", () => {
    expect(objectWebAlternative("cell", ID, "admin")).toBeUndefined();
  });
});

describe("publisherExit — a showcase listing's own page", () => {
  it("opens an https page as a web exit (a new tab, never the desktop app)", () => {
    expect(publisherExit("https://acme.test/install?x=1")).toEqual({
      href: "https://acme.test/install?x=1",
      isDesktopLink: false,
    });
  });

  it("is no link at all for anything but plain https", () => {
    for (const bad of [
      "http://acme.test",
      "javascript:alert(1)",
      "data:text/html,x",
      "https://user:pw@acme.test",
      "not a url",
      "",
      null,
      undefined,
    ]) {
      expect(publisherExit(bad)).toBeNull();
    }
  });
});

describe("joinedDoors — where a person who just joined goes next", () => {
  const POD = "https://pod.acme.example";
  const CRM = {
    client_id: "https://crm.acme.example/oauth/client.json",
    name: "Acme CRM",
    domain: "crm.acme.example",
    live: 3,
  };

  it("on a computer: the Synap app leads, then the company's apps, the phone, and the console last", () => {
    const doors = joinedDoors({
      podUrl: POD,
      email: "lea@acme.example",
      signedIn: true,
      onPhone: false,
      apps: [CRM],
    });
    expect(doors.map((d) => d.kind)).toEqual([
      "synap",
      "app",
      "phone",
      "console",
    ]);
    expect(doors[1]).toEqual({
      kind: "app",
      href: "https://crm.acme.example/",
      name: "Acme CRM",
    });
    expect(doors.at(-1)).toEqual({ kind: "console", href: "/", signIn: false });
  });

  it("the Synap door opens this pod's sign-in in the desktop app, with its download hatch", () => {
    const synap = joinedDoors({
      podUrl: POD,
      email: "lea@acme.example",
      signedIn: false,
      onPhone: false,
    })[0];
    if (synap?.kind !== "synap") throw new Error("no Synap door");
    expect(synap.exit.href).toMatch(/^synap:\/\/pair\?v=1&pod=/);
    const placed = placeExit(synap.exit, false, "member");
    expect(placed.ifNotOpened?.href).toMatch(/\/download\/browser$/);
  });

  it("off a phone, the phone door is the mobile app's install page, not synap://", () => {
    const phone = joinedDoors({
      podUrl: POD,
      signedIn: true,
      onPhone: false,
    }).find((d) => d.kind === "phone");
    expect(phone?.kind === "phone" && phone.exit).toEqual({
      href: MOBILE_FALLBACK.href,
      isDesktopLink: false,
    });
  });

  it("on a phone, the Synap door is the mobile app, with its install hatch, and no second phone door", () => {
    const doors = joinedDoors({
      podUrl: POD,
      email: "lea@acme.example",
      signedIn: false,
      onPhone: true,
    });
    expect(doors.map((d) => d.kind)).toEqual(["synap", "console"]);
    if (doors[0]?.kind !== "synap") throw new Error("no Synap door");
    const placed = placeExit(doors[0].exit, true, "member");
    expect(placed.fallback).toEqual(MOBILE_FALLBACK);
  });

  it("a pod with no public https address has no Synap door; the phone install page stays", () => {
    const doors = joinedDoors({
      podUrl: "http://localhost:4000",
      signedIn: false,
      onPhone: true,
    });
    expect(doors.map((d) => d.kind)).toEqual(["phone", "console"]);
  });

  it("not signed in, the console door is its sign-in", () => {
    expect(
      joinedDoors({ podUrl: POD, signedIn: false, onPhone: false }).at(-1)
    ).toEqual({ kind: "console", href: "/login?return=/", signIn: true });
  });

  it("an app with no live connection, or not on plain https, is not a door; one door per origin", () => {
    const doors = joinedDoors({
      podUrl: POD,
      signedIn: true,
      onPhone: false,
      apps: [
        CRM,
        { ...CRM, client_id: "https://crm.acme.example/other.json" },
        { ...CRM, client_id: "https://old.acme.example/c.json", live: 0 },
        { ...CRM, client_id: "http://plain.acme.example/c.json" },
        { ...CRM, client_id: "not a url" },
      ],
    });
    expect(doors.filter((d) => d.kind === "app")).toHaveLength(1);
  });
});
