import { describe, expect, it } from "vitest";
import {
  openIn,
  ACCOUNT_PAGES,
  MOBILE_FALLBACK,
  objectWebAlternative,
  pairLink,
  publisherExit,
  joinedDoors,
  objectDoorExit,
} from "./open-in";

const ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("openIn — every object opens on a page pod admin serves", () => {
  it("routes proposals to pod-admin's own review surface", () => {
    const exit = openIn({ kind: "object", objectKind: "proposal", id: ID });
    expect(exit).toEqual({ href: `/proposal/${ID}` });
  });

  it("opens a connection on its source's page, whatever door names it", () => {
    const href = `/sources/${ID}`;
    expect(
      openIn({ kind: "object", objectKind: "connection", id: ID })
    ).toEqual({ href });
    expect(objectDoorExit({ kind: "connection", id: ID })).toEqual({ href });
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
    "project",
    // Not drawn by `/open` (a bounce kind): the page says so, the link still
    // stays in pod admin.
    "workspace",
    "settings",
  ])("opens %s on /open", (objectKind) => {
    const exit = openIn({ kind: "object", objectKind, id: ID });
    expect(exit).toEqual({ href: `/open/${objectKind}/${ID}` });
  });

  it("a run's address params ride on its page", () => {
    const exit = openIn({
      kind: "object",
      objectKind: "run",
      id: ID,
      params: { flowType: "playbook" },
    });
    expect(exit).toEqual({ href: `/open/run/${ID}?flowType=playbook` });
  });

  it("a cell is addressed by its key", () => {
    const exit = openIn({
      kind: "object",
      objectKind: "cell",
      id: "cell:synap-renderers:board",
    });
    expect(exit.href).toBe("/open/cell/cell%3Asynap-renderers%3Aboard");
  });
});

describe("objectDoorExit — the grouped decisions row", () => {
  it("opens Review's set page with its ids, never an object page", () => {
    expect(objectDoorExit({ kind: "guide-set", id: "a/b" }).href).toBe(
      "/review?guides=a%2Fb"
    );
    expect(objectDoorExit({ kind: "decision-set", id: "a,b" }).href).toBe(
      "/review?decisions=a,b"
    );
  });
});

describe("openIn — landing surfaces are plain https", () => {
  it.each(ACCOUNT_PAGES)("account/%s is a web URL", (page) => {
    const exit =
      page === "renderer"
        ? openIn({ kind: "account", page, pod: null })
        : openIn({ kind: "account", page });
    expect(exit.href).toMatch(/^https:\/\/.+\/account\//);
  });

  it("the renderer's page is told which pod, encoded", () => {
    const at = (pod: string | null) =>
      openIn({ kind: "account", page: "renderer", pod }).href;
    expect(at("ada.pod.synap.live")).toBe(
      "https://www.synap.live/account/renderer?pod=ada.pod.synap.live"
    );
    expect(at("a&b=c")).toBe(
      "https://www.synap.live/account/renderer?pod=a%26b%3Dc"
    );
    expect(at(null)).toBe("https://www.synap.live/account/renderer");
  });

  it("guides resolve under /guides", () => {
    expect(openIn({ kind: "guide", slug: "connectors" }).href).toMatch(
      /\/guides\/connectors$/
    );
  });
});

describe("openIn — never another app", () => {
  it("no target resolves to a synap:// link", () => {
    const targets = [
      ...["proposal", "workspace", "settings", "session", "cell"].map(
        (objectKind) => ({ kind: "object", objectKind, id: ID }) as const
      ),
      ...ACCOUNT_PAGES.map((page) =>
        page === "renderer"
          ? ({ kind: "account", page, pod: null } as const)
          : ({ kind: "account", page } as const)
      ),
      { kind: "guide", slug: "quickstart" } as const,
    ];
    for (const target of targets) {
      const href = openIn(target).href;
      expect(href.startsWith("/") || href.startsWith("https://")).toBe(true);
    }
  });
});

describe("openIn — injection safety", () => {
  it("encodes ids so a crafted id cannot escape the path", () => {
    const exit = openIn({
      kind: "object",
      objectKind: "workspace",
      id: "../../evil?x=1",
    });
    expect(exit.href).toBe("/open/workspace/..%2F..%2Fevil%3Fx%3D1");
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
  it("opens an https page as a web exit (a new tab)", () => {
    expect(publisherExit("https://acme.test/install?x=1")).toEqual({
      href: "https://acme.test/install?x=1",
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

describe("pairLink — the phone's pairing link", () => {
  it("carries the pod's origin and the email as hints", () => {
    expect(pairLink("https://pod.acme.example/x", "lea@acme.example")).toBe(
      "synap://pair?v=1&pod=https%3A%2F%2Fpod.acme.example&email=lea%40acme.example"
    );
  });

  it("is no link for a pod no phone can reach", () => {
    for (const bad of [
      "http://localhost:4000",
      "http://pod.acme.example",
      "https://127.0.0.1",
      "ftp://pod.acme.example",
      "not a url",
    ]) {
      expect(pairLink(bad)).toBeNull();
    }
  });
});

describe("joinedDoors — where a person who just joined goes next", () => {
  const POD = "https://pod.acme.example";
  // As `apps.podApproved` lists it: approved for everyone, read by members.
  const CRM = {
    name: "Acme CRM",
    domain: "crm.acme.example",
    href: "https://crm.acme.example",
  };

  it("on a computer: the company's apps, the phone's install page, and the console last; no app link", () => {
    const doors = joinedDoors({
      podUrl: POD,
      email: "lea@acme.example",
      signedIn: true,
      onPhone: false,
      apps: [CRM],
    });
    expect(doors.map((d) => d.kind)).toEqual(["app", "phone", "console"]);
    expect(doors[0]).toEqual({
      kind: "app",
      href: "https://crm.acme.example/",
      name: "Acme CRM",
    });
    expect(doors.at(-1)).toEqual({ kind: "console", href: "/", signIn: false });
    expect(JSON.stringify(doors)).not.toContain("synap://");
  });

  it("off a phone, the phone door is the mobile app's install page", () => {
    const phone = joinedDoors({
      podUrl: POD,
      signedIn: true,
      onPhone: false,
    }).find((d) => d.kind === "phone");
    expect(phone?.kind === "phone" && phone.exit).toEqual({
      href: MOBILE_FALLBACK.href,
    });
  });

  it("on a phone, the mobile app's pairing link leads, and no second phone door", () => {
    const doors = joinedDoors({
      podUrl: POD,
      email: "lea@acme.example",
      signedIn: false,
      onPhone: true,
    });
    expect(doors.map((d) => d.kind)).toEqual(["relay", "console"]);
    expect(doors[0]).toEqual({
      kind: "relay",
      href: pairLink(POD, "lea@acme.example"),
    });
  });

  it("a pod with no public https address has no pairing door; the phone install page stays", () => {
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
    ).toEqual({ kind: "console", href: "/login?return=%2F", signIn: true });
  });

  it("an app with no https page is not a door; one door per page", () => {
    const doors = joinedDoors({
      podUrl: POD,
      signedIn: true,
      onPhone: false,
      apps: [
        CRM,
        { ...CRM, name: "Acme CRM again" },
        { ...CRM, href: null },
        { ...CRM, href: "http://plain.acme.example" },
        { ...CRM, href: "not a url" },
      ],
    });
    expect(doors.filter((d) => d.kind === "app")).toEqual([
      { kind: "app", href: "https://crm.acme.example/", name: "Acme CRM" },
    ]);
  });

  it("an app approved by its host alone is named by that host", () => {
    const doors = joinedDoors({
      podUrl: POD,
      signedIn: true,
      onPhone: false,
      apps: [{ name: "", domain: null, href: "https://claude.ai" }],
    });
    expect(doors[0]).toEqual({
      kind: "app",
      href: "https://claude.ai/",
      name: "claude.ai",
    });
  });
});
