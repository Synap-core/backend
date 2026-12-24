import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  addConnectionHref,
  connectionRows,
  findService,
  serviceCrumbOf,
  serviceKeyOfConnection,
} from "./service-page-model";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import { SERVICE_PAGE_CATALOGS } from "./service-page-copy";
import type { ConnectionInput, ServiceInput } from "./source-list-model";

const TOOL_ID = "7d1e3a52-4b6c-4f0a-9c2d-8e5f1a3b6c70";

const conn = (over: Partial<ConnectionInput>): ConnectionInput => ({
  id: "c1",
  store: "connection",
  provider: "google",
  kind: "account",
  name: "Google",
  account: null,
  workspaceId: null,
  ownerUserId: null,
  intakes: [{ type: "mail", lastArrivalAt: null }],
  state: "live",
  href: "/sources/c1",
  ...over,
});

const google: ServiceInput = {
  key: "google",
  kind: "service",
  provider: "google",
  name: "Google",
  state: "needs_you",
  connections: [
    conn({ id: "acct", account: "me@example.com" }),
    conn({
      id: "key1",
      kind: "key",
      provider: "google-calendar",
      name: "Calendar key",
      href: "/sources/key1",
      state: "needs_you",
    }),
    conn({
      id: "hook",
      store: "webhook_subscription",
      kind: "webhook",
      provider: "generic",
      name: "Drive hook",
      href: "/sources/hook",
    }),
    conn({
      id: "feed1",
      store: "source_config",
      kind: "feed",
      provider: "rss",
      name: "Docs feed",
      href: "/sources/feed1",
      intakes: [{ type: "raw", lastArrivalAt: null }],
    }),
    conn({
      id: "code_host:42",
      store: "code_host",
      provider: "github",
      name: "GitHub · acme",
      href: "/sources/code_host%3A42",
    }),
  ],
};

describe("the service page lists each connection with its kind and its own door", () => {
  const rows = connectionRows(google, {
    isAdmin: true,
    mineIds: new Set(["acct"]),
  });
  it("one row per connection, in the server's order", () => {
    expect(rows.map((r) => r.id)).toEqual([
      "acct",
      "key1",
      "hook",
      "feed1",
      "code_host:42",
    ]);
  });
  it("each kind has its word: account, key, webhook, feed, GitHub account", () => {
    expect(rows.map((r) => r.kind)).toEqual([
      "account",
      "key",
      "webhook",
      "feed",
      "githubAccount",
    ]);
    for (const k of ["account", "key", "webhook", "feed", "githubAccount"]) {
      expect(SERVICE_PAGE_CATALOGS.en).toHaveProperty(`kind.${k}`);
      expect(SERVICE_PAGE_CATALOGS.fr).toHaveProperty(`kind.${k}`);
    }
  });
  it("its door is the connection's own page (feed included); its name is the package's, not an id", () => {
    expect(rows.map((r) => r.href)).toEqual([
      "/sources/c1",
      "/sources/key1",
      "/sources/hook",
      "/sources/feed1",
      "/sources/code_host%3A42",
    ]);
    expect(rows.find((r) => r.id === "key1")!.name).toBe("Calendar key");
    expect(rows[0]!.accountHint).toBe("me@example.com");
  });
  it("shows whose it is to an admin, never to a member", () => {
    expect(rows.map((r) => r.owner)).toEqual([
      "mine",
      "other",
      "other",
      "other",
      "other",
    ]);
    const member = connectionRows(google, {
      isAdmin: false,
      mineIds: new Set(),
    });
    expect(member.every((r) => r.owner === null)).toBe(true);
  });
  it("a tool webhook opens its tool's page", () => {
    const [row] = connectionRows(
      {
        ...google,
        connections: [
          conn({
            id: TOOL_ID,
            store: "tool_webhook",
            kind: "webhook",
            href: null,
          }),
        ],
      },
      { isAdmin: false, mineIds: new Set() }
    );
    expect(row!.href).not.toBeNull();
    expect(row!.href).toBe(objectPage("tool", TOOL_ID));
  });
});

describe("an old /sources/<connectionId> link resolves to its service", () => {
  const sources = [
    { id: "acct", connectionIds: ["acct", "acct-2"] },
    { id: "key1" },
  ];
  it("by the connection's own id", () => {
    expect(serviceKeyOfConnection([google], sources, "key1")).toBe("google");
  });
  it("by a registry id merged into it", () => {
    expect(serviceKeyOfConnection([google], sources, "acct-2")).toBe("google");
  });
  it("null for an id this reader does not hold", () => {
    expect(serviceKeyOfConnection([google], sources, "nope")).toBeNull();
  });
  it("findService reads a key with a colon", () => {
    const cap = { ...google, key: "capability:x" };
    expect(findService([google, cap], "capability:x")).toBe(cap);
    expect(findService([google], "capability:x")).toBeNull();
  });
});

describe("Add a connection", () => {
  it("names the service's family when the marks know it", () => {
    expect(addConnectionHref(google)).toBe("/sources/add?service=google");
  });
  it("is plain Add a source for a service the marks do not know and for an address", () => {
    expect(
      addConnectionHref({ ...google, key: "capability:x", provider: "generic" })
    ).toBe("/sources/add");
    expect(addConnectionHref({ ...google, kind: "address" })).toBe(
      "/sources/add"
    );
  });
});

describe("the words", () => {
  it("are in both languages with the same shape", () => {
    expect(catalogProblems(SERVICE_PAGE_CATALOGS)).toEqual([]);
  });
  it("a failed read is not 'not found' on the service page", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./service-page.tsx", import.meta.url)),
      "utf8"
    );
    expect(src.indexOf("read.isError")).toBeGreaterThan(-1);
    expect(src.indexOf("read.isError")).toBeLessThan(
      src.indexOf('t("notFound.title")')
    );
    expect(src).toContain("unavailable.length");
  });
});

describe("the breadcrumb names the service, and an account label of null draws nothing", () => {
  it("Sources › service › name: the crumb of a connection is its service page", () => {
    const data = {
      services: [google],
      sources: [{ id: "acct" }],
    };
    expect(serviceCrumbOf(data, "acct")).toEqual({
      label: "Google",
      href: "/sources/service/google",
    });
    expect(serviceCrumbOf(data, "nope")).toBeNull();
    expect(serviceCrumbOf(undefined, "acct")).toBeNull();
  });
  it("an address that names no service has no service step", () => {
    const address: ServiceInput = {
      ...google,
      key: "address:x",
      kind: "address",
      connections: [conn({ id: "x" })],
    };
    expect(
      serviceCrumbOf({ services: [address], sources: [{ id: "x" }] }, "x")
    ).toBeNull();
  });
  it("null, blank or repeated labels are nothing, never an id", () => {
    const entry: ServiceInput = {
      ...google,
      connections: [
        conn({ id: "a", account: null }),
        conn({ id: "b", account: "  " }),
        conn({ id: "c", name: "octo", account: "Octo" }),
      ],
    };
    const out = connectionRows(entry, { isAdmin: false, mineIds: new Set() });
    expect(out.map((r) => r.accountHint)).toEqual([null, null, null]);
  });
});
