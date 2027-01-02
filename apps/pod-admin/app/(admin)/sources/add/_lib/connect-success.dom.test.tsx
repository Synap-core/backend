// @vitest-environment jsdom
/**
 * The success step, mounted over a fake tRPC and a fake connect hook: it
 * draws only what the pod proved (the account's own name, the verbs the tool
 * brings with the ones that ask first marked, GitHub's repository count), and
 * a read that failed is an error row with a retry, never an empty list. Every
 * name is invented.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

type Read = {
  data?: unknown;
  error?: unknown;
  isLoading?: boolean;
};

const h = vi.hoisted(() => ({
  view: { kind: "connected", connectionId: "c1" } as Record<string, unknown>,
  reads: {} as Record<string, unknown>,
  pushed: [] as string[],
  asked: {} as Record<string, unknown>,
  refetched: [] as string[],
  applied: [] as Array<{ path: string; input: unknown }>,
  mutations: {} as Record<string, unknown>,
}));

vi.mock("../../../../../lib/trpc", () => {
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useQuery")
          return (input: unknown) => {
            h.asked[path] = input;
            const r = (h.reads[path] ?? {}) as Read;
            return {
              data: r.data,
              error: r.error ?? null,
              isError: Boolean(r.error),
              isLoading: Boolean(r.isLoading),
              isFetching: false,
              refetch: async () => void h.refetched.push(path),
            };
          };
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              h.applied.push({ path, input });
              const out = h.mutations[path];
              if (out instanceof Error) throw out;
              return typeof out === "function"
                ? (out as (i: unknown) => unknown)(input)
                : out;
            },
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (to: string) => void h.pushed.push(to),
    replace() {},
    refresh() {},
  }),
}));
vi.mock("../../../../_lib/connect/provider-connect", () => ({
  useProviderConnect: () => ({
    service: "x",
    view: h.view,
    retry: () => void h.refetched.push("connect"),
  }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

import { ConnectSuccess } from "./connect-success";

let root: Root | null = null;
let host: HTMLElement;
function open(
  service: string,
  over: {
    add?: boolean;
    landed?: { connectionId: string; reconnected: boolean };
    comesIn?: ReactNode;
  } = {}
) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <ConnectSuccess
        service={service}
        name={service === "github" ? "GitHub" : "Gmail"}
        href={`/sources/service/${service}`}
        head={(title) => <h1>{title}</h1>}
        add={over.add}
        landed={over.landed}
        comesIn={over.comesIn}
      />
    );
  });
}
function reset() {
  h.view = { kind: "connected", connectionId: "c1" };
  h.reads = {};
  h.pushed = [];
  h.refetched = [];
  h.applied = [];
  h.mutations = {};
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  reset();
});

const verbs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `mail.verb${i}`,
    label: `Verb number ${i}`,
    governance: i === 1 ? "propose" : "auto",
  }));
const sections = (integrationVerbs: unknown[]) => ({
  data: {
    integrations: [
      {
        name: "Gmail",
        connection: { provider: "google-mail" },
        verbs: integrationVerbs,
      },
    ],
  },
});
const sources = {
  data: {
    services: [
      {
        provider: "google",
        connections: [
          { provider: "google-mail", kind: "account", account: "ada@x.test" },
        ],
      },
    ],
  },
};

describe("success", () => {
  it("shows the account's name and what it switched on, the asking ones marked", () => {
    h.reads["connectors.sources"] = sources;
    h.reads["capabilities.registry.sections"] = sections(verbs(3));
    open("gmail");
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    expect(host.querySelector("h1")?.textContent).toBe("Gmail is connected");
    expect(host.querySelector("[data-account-line]")?.textContent).toBe(
      "ada@x.test"
    );
    const items = [...host.querySelectorAll("[data-switched-on] li")];
    expect(items.map((li) => li.textContent)).toEqual([
      "Verb number 0",
      "Verb number 2",
      "Verb number 1Asks you first",
    ]);
    expect(host.querySelectorAll("[data-asks-first]")).toHaveLength(1);
  });

  it("names the account a sign-in just added, among several, and says a reconnect is one", () => {
    h.reads["connectors.sources"] = {
      data: {
        services: [
          {
            provider: "google",
            connections: [
              {
                provider: "google-mail",
                kind: "account",
                account: "ada@x.test",
              },
              {
                provider: "google-mail",
                kind: "account",
                account: "bob@x.test",
                landed: true,
              },
            ],
          },
        ],
      },
    };
    open("gmail", {
      add: true,
      landed: { connectionId: "conn-bob", reconnected: false },
    });
    expect(host.querySelector("h1")?.textContent).toBe(
      "Another Gmail account is connected"
    );
    expect(host.querySelector("[data-account-line]")?.textContent).toBe(
      "bob@x.test"
    );
    expect(h.asked["connectors.sources"]).toEqual({
      whose: "mine",
      landedConnectionId: "conn-bob",
    });
    act(() => root?.unmount());
    host.remove();
    open("gmail", {
      landed: { connectionId: "conn-ada", reconnected: true },
    });
    expect(host.querySelector("h1")?.textContent).toBe("Gmail is reconnected");
    expect(h.asked["connectors.sources"]).toEqual({
      whose: "mine",
      landedConnectionId: "conn-ada",
    });
  });

  it("caps a long list with Show all N, and Show all reveals the rest", () => {
    h.reads["capabilities.registry.sections"] = sections(verbs(7));
    open("gmail");
    expect(host.querySelectorAll("[data-switched-on] li")).toHaveLength(4);
    const all = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Show all 7")
    )!;
    act(() => all.click());
    expect(host.querySelectorAll("[data-switched-on] li")).toHaveLength(7);
  });

  it("GitHub: the account it was verified as and the repository count", () => {
    h.reads["preferences.codeHostConnections"] = {
      data: {
        connections: [
          {
            installationId: "1",
            account: { login: "ada-dev" },
            repositories: {
              selection: "selected",
              names: ["a", "b", "c"],
              truncated: false,
            },
          },
        ],
      },
    };
    open("github");
    expect(host.querySelector("[data-github-facts]")?.textContent).toBe(
      "ada-dev · 3 repositories"
    );
  });

  it("GitHub: repositories the Control Plane could not read are said so, not 0", () => {
    h.reads["preferences.codeHostConnections"] = {
      data: {
        connections: [
          {
            installationId: "1",
            account: { login: "ada-dev" },
            repositories: { error: "boom" },
          },
        ],
      },
    };
    open("github");
    const line = host.querySelector("[data-github-facts]")!.textContent!;
    expect(line).toContain("couldn’t be read");
    expect(line).not.toContain("0 repositories");
  });

  it("a failed verbs read is an error with a retry, not an empty list and not nothing", () => {
    h.reads["capabilities.registry.sections"] = { error: new Error("down") };
    open("gmail");
    expect(host.querySelector("[data-switched-on]")).toBeNull();
    expect(host.textContent).toContain("What it can do couldn’t be read");
    const retry = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Try again"
    )!;
    act(() => retry.click());
    expect(h.refetched).toContain("capabilities.registry.sections");
  });

  it("a tool that declares no verbs omits the section (a fact, not a failure)", () => {
    h.reads["capabilities.registry.sections"] = sections([]);
    open("gmail");
    expect(host.querySelector("[data-switched-on]")).toBeNull();
    expect(host.textContent).not.toContain("couldn’t be read");
  });

  it("one filled button: Done goes to the source's page", () => {
    open("gmail");
    const done = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Done"
    )!;
    act(() => done.click());
    expect(h.pushed).toEqual(["/sources/service/gmail"]);
  });
});

describe("what the source skips", () => {
  const SOURCES = {
    data: {
      services: [
        {
          provider: "google",
          connections: [
            {
              provider: "google-mail",
              kind: "account",
              account: "a@x.test",
              href: "/sources/conn-1",
            },
          ],
        },
      ],
    },
  };
  const comesIn = <p>Mail</p>;
  it("lists the rules in force, read by the connection, with a way to the source page", () => {
    h.reads["connectors.sources"] = SOURCES;
    h.reads["connectors.intakeRules"] = {
      data: {
        kinds: [
          {
            kind: "email",
            exclude: [
              { key: "a", label: "Promotions" },
              { key: "b", label: "Spam" },
            ],
            suggested: [],
          },
        ],
      },
    };
    open("gmail", { comesIn });
    expect(h.asked["connectors.intakeRules"]).toEqual({
      connectionId: "conn-1",
    });
    const line = host.querySelector("[data-skips]")!;
    expect(line.textContent).toBe(
      "Skips: Promotions and Spam. Change this on the source page."
    );
    expect(line.querySelector("a")?.getAttribute("href")).toBe(
      "/sources/conn-1"
    );
  });
  it("draws nothing when no rule applies or the read failed", () => {
    h.reads["connectors.sources"] = SOURCES;
    h.reads["connectors.intakeRules"] = {
      data: { kinds: [{ kind: "email", exclude: [], suggested: [] }] },
    };
    open("gmail", { comesIn });
    expect(host.querySelector("[data-skips]")).toBeNull();
    reset();
    h.reads["connectors.sources"] = SOURCES;
    h.reads["connectors.intakeRules"] = { error: new Error("down") };
    open("gmail", { comesIn });
    expect(host.querySelector("[data-skips]")).toBeNull();
  });
});

describe("the other states", () => {
  it("a read in flight is arriving: no success mark, no Done", () => {
    h.view = { kind: "loading" };
    open("gmail");
    expect(host.querySelector("[data-success=arriving]")).not.toBeNull();
    expect(host.querySelector("[data-success-mark=success]")).toBeNull();
    expect(host.querySelector("h1")?.textContent).toBe("Checking Gmail…");
    expect(
      [...host.querySelectorAll("button")].map((b) => b.textContent)
    ).toEqual(["Skip for now"]);
  });

  it("an install waiting on a yes is not drawn as a success", () => {
    h.view = { kind: "pending_install", proposalIds: ["p-1"] };
    open("gmail");
    expect(host.querySelector("[data-success=needsYes]")).not.toBeNull();
    const review = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Review the request"
    )!;
    act(() => review.click());
    expect(h.pushed).toEqual(["/proposal/p-1"]);
  });

  it("a failed read says so, with a retry, never a success", () => {
    h.view = { kind: "failed" };
    open("gmail");
    expect(host.querySelector("[data-success=failed]")).not.toBeNull();
    expect(host.textContent).toContain("couldn’t be checked");
    expect(host.querySelector("[data-success-mark=success]")).toBeNull();
  });

  it("a failed read: Try again is the one filled button and retries the read", () => {
    h.view = { kind: "failed" };
    open("gmail");
    const primary = host.querySelectorAll<HTMLElement>("button[data-primary]");
    expect(primary).toHaveLength(1);
    expect(text(primary[0]!)).toBe("Try again");
    act(() => primary[0]!.click());
    expect(h.refetched).toContain("connect");
  });

  it("no such account: failed, with Try again back to the connect step", () => {
    h.view = { kind: "not_connected" };
    open("gmail", { add: true });
    const again = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Try again"
    )!;
    act(() => again.click());
    expect(h.pushed).toEqual(["/sources/add?step=service&service=gmail&add=1"]);
  });
});

// ─── Setup offers ───────────────────────────────────────────────────

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ID3 = "33333333-3333-4333-8333-333333333333";
const ID4 = "44444444-4444-4444-8444-444444444444";
const offer = (over: Record<string, unknown>) => ({
  kind: "automation",
  id: ID1,
  name: "Offer one",
  description: "Does a thing",
  level: "in_pod_off",
  readOnly: true,
  why: { type: "verb", value: "x" },
  ...over,
});
const OFFERS = "connectors.setupOffers";
const APPLY = "connectors.applySetupOffers";
const level = (offers: unknown[]) => ({ ok: true, offers });
const read = (inPod: unknown, catalog: unknown) => ({
  data: { tool: { verbs: [], capabilityKeys: [] }, inPod, catalog },
});
const text = (el: Element) => el.textContent ?? "";
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => text(b).includes(label));
const settle = () => act(async () => {});
/** Switch one row by its key (a catalog row starts OFF: decision f7edcccb). */
const flip = (key: string) =>
  act(() =>
    host
      .querySelector(`[data-offer='${key}']`)!
      .querySelector<HTMLInputElement>("input")!
      .click()
  );
const DECLINE = "connectors.declineSetupOffers";

describe("setup offers", () => {
  it("own offers start ON, a catalog offer starts OFF under its heading; Turn on counts the ON ones", () => {
    h.reads[OFFERS] = read(
      level([
        offer({}),
        offer({ id: ID2, name: "Offer two", readOnly: false }),
      ]),
      level([
        offer({
          kind: "package",
          id: undefined,
          slug: "pkg-a",
          name: "Package A",
          readOnly: false,
          level: "installable",
        }),
      ])
    );
    open("gmail");
    const rows = [...host.querySelectorAll("[data-offer]")];
    expect(rows.map((r) => r.getAttribute("data-offer"))).toEqual([
      `automation:${ID1}`,
      `automation:${ID2}`,
      "package:pkg-a",
    ]);
    const switches = [...host.querySelectorAll<HTMLInputElement>("input")];
    expect(switches.map((i) => i.checked)).toEqual([true, true, false]);
    const catalog = host.querySelector("[data-offers-catalog]")!;
    expect(catalog.querySelector("h3")!.textContent).toBe("From the catalog");
    expect(
      catalog.querySelector("[data-offer='package:pkg-a']")
    ).not.toBeNull();
    expect(button("Turn on 2")).toBeDefined();
    expect(button("Done")).toBeUndefined();
    // Switched on, it counts like the others.
    flip("package:pkg-a");
    expect(button("Turn on 3")).toBeDefined();
    // ONE filled button: the primary alone.
    expect(
      host.querySelectorAll("button[data-primary], button.bg-primary").length
    ).toBeLessThanOrEqual(1);
  });

  it("a read-only offer says it runs by itself; a writing one asks first", () => {
    h.reads[OFFERS] = read(
      level([
        offer({}),
        offer({ id: ID2, name: "Offer two", readOnly: false }),
      ]),
      level([])
    );
    open("gmail");
    const [ro, rw] = [...host.querySelectorAll("[data-offer]")];
    expect(ro!.querySelector("[data-runs-by-itself]")).not.toBeNull();
    expect(ro!.querySelector("[data-asks-first]")).toBeNull();
    expect(ro!.querySelector("button[data-runs-by-itself]")).toBeNull();
    expect(rw!.querySelector("[data-asks-first]")).not.toBeNull();
  });

  it("the Asks you first mark changes ONE offer to Runs by itself, and back", () => {
    h.reads[OFFERS] = read(
      level([offer({ readOnly: false }), offer({ id: ID2, readOnly: false })]),
      level([])
    );
    open("gmail");
    const first = () => host.querySelectorAll("[data-offer]")[0]!;
    act(() => first().querySelector<HTMLElement>("[data-asks-first]")!.click());
    expect(first().querySelector("[data-asks-first]")).toBeNull();
    expect(first().querySelector("button[data-runs-by-itself]")).not.toBeNull();
    expect(
      host
        .querySelectorAll("[data-offer]")[1]!
        .querySelector("[data-asks-first]")
    ).not.toBeNull();
    act(() =>
      first().querySelector<HTMLElement>("button[data-runs-by-itself]")!.click()
    );
    expect(first().querySelector("[data-asks-first]")).not.toBeNull();
  });

  it("caps at three with Show all N, in-pod before catalog", () => {
    h.reads[OFFERS] = read(
      level([offer({ id: ID1 }), offer({ id: ID2 })]),
      level([
        offer({
          kind: "package",
          id: undefined,
          slug: "p1",
          readOnly: false,
          level: "installable",
        }),
        offer({
          kind: "package",
          id: undefined,
          slug: "p2",
          readOnly: false,
          level: "installable",
        }),
      ])
    );
    open("gmail");
    expect(host.querySelectorAll("[data-offer]")).toHaveLength(3);
    act(() => button("Show all 4")!.click());
    expect(host.querySelectorAll("[data-offer]")).toHaveLength(4);
    expect(
      host.querySelectorAll("[data-offer]")[3]!.getAttribute("data-offer")
    ).toBe("package:p2");
  });

  it("switching every offer off falls back to the step's own Done", () => {
    h.reads[OFFERS] = read(level([offer({})]), level([]));
    open("gmail");
    act(() => host.querySelector<HTMLInputElement>("input")!.click());
    expect(button("Turn on")).toBeUndefined();
    act(() => button("Done")!.click());
    expect(h.pushed).toEqual(["/sources/service/gmail"]);
    expect(h.applied).toEqual([]);
  });

  it("Turn on sends writes only for an offer that writes, and the person's choice", async () => {
    h.reads[OFFERS] = read(
      level([
        offer({}),
        offer({ id: ID2, name: "Offer two", readOnly: false }),
      ]),
      level([
        offer({
          kind: "package",
          id: undefined,
          slug: "pkg-a",
          name: "Package A",
          readOnly: false,
          level: "installable",
        }),
      ])
    );
    h.mutations[APPLY] = { results: [] };
    open("gmail");
    // Offer two: let it run by itself. The package stays on ask first.
    const two = host.querySelectorAll("[data-offer]")[1]!;
    act(() => two.querySelector<HTMLElement>("[data-asks-first]")!.click());
    flip("package:pkg-a");
    await act(async () => button("Turn on 3")!.click());
    expect(h.applied).toEqual([
      {
        path: APPLY,
        input: {
          provider: "gmail",
          offers: [
            { kind: "automation", id: ID1 },
            { kind: "automation", id: ID2, writes: "auto" },
            // A catalog install stamps no mode: no writes, no claim.
            { kind: "package", slug: "pkg-a" },
          ],
        },
      },
    ]);
  });

  it("a catalog offer is asked for as a package by slug (even a catalog automation) and has no writes choice", async () => {
    h.reads[OFFERS] = read(
      level([]),
      level([
        offer({
          kind: "automation",
          id: undefined,
          slug: "cat-auto",
          name: "Catalog automation",
          readOnly: false,
          level: "installable",
        }),
      ])
    );
    h.mutations[APPLY] = { results: [{ status: "applied" }] };
    open("gmail");
    const row = host.querySelector("[data-offer]")!;
    // No mode mark at all: an install is not stamped, so none is claimed.
    expect(row.querySelector("[data-asks-first]")).toBeNull();
    expect(row.querySelector("[data-runs-by-itself]")).toBeNull();
    expect(text(row)).not.toContain("Package");
    expect(host.querySelector("[data-offers-catalog] h3")!.textContent).toBe(
      "From the catalog"
    );
    expect(button("Turn on")).toBeUndefined();
    flip("automation:cat-auto");
    await act(async () => button("Turn on 1")!.click());
    expect(h.applied[0]!.input).toEqual({
      provider: "gmail",
      offers: [{ kind: "package", slug: "cat-auto" }],
    });
  });

  it("a switched-off offer is not sent", async () => {
    h.reads[OFFERS] = read(
      level([offer({}), offer({ id: ID2, name: "Offer two" })]),
      level([])
    );
    h.mutations[APPLY] = { results: [{ status: "applied" }] };
    open("gmail");
    act(() => host.querySelector<HTMLInputElement>("input")!.click());
    await act(async () => button("Turn on 1")!.click());
    expect((h.applied[0]!.input as { offers: unknown[] }).offers).toEqual([
      { kind: "automation", id: ID2 },
    ]);
  });

  it("each row shows its own result: applied, waiting for your yes, failed with a retry", async () => {
    h.reads[OFFERS] = read(
      level([
        offer({}),
        offer({ id: ID2, name: "Offer two", readOnly: false }),
      ]),
      level([
        offer({
          kind: "package",
          id: undefined,
          slug: "pkg-a",
          name: "Package A",
          readOnly: false,
          level: "installable",
        }),
      ])
    );
    h.mutations[APPLY] = {
      results: [
        { status: "applied" },
        { status: "proposed", proposalId: "p-9" },
        { status: "failed", reason: "The catalog is unreachable." },
      ],
    };
    open("gmail");
    flip("package:pkg-a");
    await act(async () => button("Turn on 3")!.click());
    const marks = [...host.querySelectorAll("[data-offer-result]")];
    expect(marks.map((m) => m.getAttribute("data-offer-result"))).toEqual([
      "applied",
      "proposed",
      "failed",
    ]);
    expect(text(marks[1]!)).toBe("Sent for your approval");
    expect(text(marks[2]!)).toContain("The catalog is unreachable.");
    // The step's normal end: Done, no second Turn on.
    expect(button("Turn on")).toBeUndefined();
    expect(button("Done")).toBeDefined();
    // Retry sends THAT offer alone.
    h.mutations[APPLY] = { results: [{ status: "applied" }] };
    await act(async () => marks[2]!.querySelector("button")!.click());
    expect(h.applied[1]!.input).toEqual({
      provider: "gmail",
      offers: [{ kind: "package", slug: "pkg-a" }],
    });
    expect(
      [...host.querySelectorAll("[data-offer-result]")].map((m) =>
        m.getAttribute("data-offer-result")
      )
    ).toEqual(["applied", "proposed", "applied"]);
  });

  it("a result whose writes mode could not be set says so, never claims asks first", async () => {
    h.reads[OFFERS] = read(
      level([
        offer({ readOnly: false }),
        offer({ id: ID2, name: "Offer two", readOnly: false }),
      ]),
      level([])
    );
    h.mutations[APPLY] = {
      results: [
        { status: "applied", writes: "ask_first", writesApplied: true },
        { status: "proposed", writes: "ask_first", writesApplied: false },
      ],
    };
    open("gmail");
    await act(async () => button("Turn on 2")!.click());
    const rows = [...host.querySelectorAll("[data-offer]")];
    expect(rows[0]!.querySelector("[data-offer-mode-not-set]")).toBeNull();
    expect(
      rows[1]!.querySelector("[data-offer-mode-not-set]")?.textContent
    ).toContain("couldn’t be set");
    expect(rows[1]!.querySelector("[data-asks-first]")).toBeNull();
  });

  it("a request that did not go through says so, with a retry, and keeps Turn on", async () => {
    h.reads[OFFERS] = read(level([offer({})]), level([]));
    h.mutations[APPLY] = new Error("network");
    open("gmail");
    await act(async () => button("Turn on 1")!.click());
    await settle();
    expect(host.textContent).toContain("Turning on didn’t go through");
    expect(host.querySelector("[data-offer-result]")).toBeNull();
    expect(button("Turn on 1")).toBeDefined();
  });

  it("inPod failed: the error is said AND the catalog offers still show", () => {
    h.reads[OFFERS] = read(
      { ok: false, reason: "boom" },
      level([
        offer({
          kind: "package",
          id: undefined,
          slug: "pkg-a",
          readOnly: false,
          level: "installable",
        }),
      ])
    );
    open("gmail");
    expect(host.textContent).toContain("Your own suggestions");
    expect(host.textContent).toContain("couldn’t be read");
    expect(host.querySelectorAll("[data-offer]")).toHaveLength(1);
    const retry = button("Try again")!;
    act(() => retry.click());
    expect(h.refetched).toContain(OFFERS);
  });

  it("catalog failed: the error is said AND the in-pod offers still show", () => {
    h.reads[OFFERS] = read(level([offer({})]), { ok: false, reason: "boom" });
    open("gmail");
    expect(host.textContent).toContain(
      "The catalog’s suggestions couldn’t be read"
    );
    expect(host.querySelectorAll("[data-offer]")).toHaveLength(1);
  });

  it("a failed read is an error row, never drawn as no offers", () => {
    h.reads[OFFERS] = { error: new Error("down") };
    open("gmail");
    expect(host.textContent).toContain("What else could be turned on");
    expect(host.querySelector("[data-setup-offers]")).not.toBeNull();
    expect(button("Done")).toBeDefined();
  });

  it("no offers at all: the section is omitted, with no empty shell", () => {
    h.reads[OFFERS] = read(level([]), level([]));
    open("gmail");
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
    expect(host.textContent).not.toContain("Also ready");
    expect(button("Done")).toBeDefined();
  });

  it("only unmatchable catalog rows: omitted too, no noise", () => {
    h.reads[OFFERS] = read(level([]), { ok: true, offers: [], unmatchable: 4 });
    open("gmail");
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
  });

  it("a tool the pod has not seen (NOT_FOUND) omits the section", () => {
    h.reads[OFFERS] = {
      error: Object.assign(new Error("Tool not found"), {
        data: { code: "NOT_FOUND" },
      }),
    };
    open("gmail");
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
    expect(host.textContent).not.toContain("couldn’t be read");
  });
});

// ─── The review round ───────────────────────────────────────────────

const pkg = (slug: string) =>
  offer({
    kind: "package",
    id: undefined,
    slug,
    name: `Package ${slug}`,
    readOnly: false,
    level: "installable",
  });
const dataPrimary = () => [
  ...host.querySelectorAll<HTMLButtonElement>("button[data-primary]"),
];

describe("the primary does not change its mind", () => {
  it("while the offers read is out it is disabled and says it is checking, never Done", () => {
    h.reads[OFFERS] = { isLoading: true };
    open("gmail");
    const [primary, ...more] = dataPrimary();
    expect(more).toHaveLength(0);
    expect(text(primary!)).toBe("Checking what it can turn on…");
    expect(primary!.disabled).toBe(true);
    expect(button("Done")).toBeUndefined();
    // A quiet placeholder holds the room of the section.
    expect(host.querySelector("[data-setup-offers-loading]")).not.toBeNull();
  });

  it("the same while the verbs read is out", () => {
    h.reads["capabilities.registry.sections"] = { isLoading: true };
    h.reads[OFFERS] = read(level([]), level([]));
    open("gmail");
    expect(text(dataPrimary()[0]!)).toBe("Checking what it can turn on…");
    expect(host.querySelector("[data-switched-on-loading]")).not.toBeNull();
  });

  it("once both reads settle it is Done, or Turn on N", () => {
    h.reads[OFFERS] = read(level([offer({})]), level([]));
    open("gmail");
    expect(text(dataPrimary()[0]!)).toBe("Turn on 1");
    expect(dataPrimary()[0]!.disabled).toBe(false);
  });
});

describe("Try again respects the switches", () => {
  it("a row switched off after the request failed is not turned on by the retry", async () => {
    h.reads[OFFERS] = read(
      level([offer({}), offer({ id: ID2, name: "Offer two" })]),
      level([])
    );
    h.mutations[APPLY] = new Error("network");
    open("gmail");
    await act(async () => button("Turn on 2")!.click());
    await settle();
    expect(host.textContent).toContain("Turning on didn’t go through");
    // Switch the second one off, then retry.
    act(() => host.querySelectorAll<HTMLInputElement>("input")[1]!.click());
    h.mutations[APPLY] = { results: [{ status: "applied" }] };
    await act(async () => button("Try again")!.click());
    expect(h.applied).toHaveLength(2);
    expect(h.applied[1]!.input).toEqual({
      provider: "gmail",
      offers: [{ kind: "automation", id: ID1 }],
    });
  });

  it("Turn on does not expand the list as a side effect", async () => {
    h.reads[OFFERS] = read(
      level([
        offer({ id: ID1 }),
        offer({ id: ID2 }),
        offer({ id: ID3 }),
        offer({ id: ID4 }),
      ]),
      level([])
    );
    h.mutations[APPLY] = {
      results: [
        { status: "applied" },
        { status: "applied" },
        { status: "applied" },
        { status: "applied" },
      ],
    };
    open("gmail");
    await act(async () => button("Turn on 4")!.click());
    expect(host.querySelectorAll("[data-offer]")).toHaveLength(3);
    expect(button("Show all 4")).toBeDefined();
  });
});

describe("what the offers say about themselves", () => {
  it("one quiet sentence above the list, only while a row can be changed", () => {
    h.reads[OFFERS] = read(level([offer({ readOnly: false })]), level([]));
    open("gmail");
    expect(host.querySelector("[data-offers-hint]")?.textContent).toBe(
      "Anything that changes something asks you first. You can change it per item."
    );
  });

  it("no sentence when nothing can be changed (read-only and catalog rows)", () => {
    h.reads[OFFERS] = read(level([offer({})]), level([pkg("p1")]));
    open("gmail");
    expect(host.querySelector("[data-offers-hint]")).toBeNull();
  });

  it("a catalog install that comes back without a mode never says the mode could not be set", async () => {
    h.reads[OFFERS] = read(level([]), level([pkg("p1")]));
    h.mutations[APPLY] = {
      results: [
        { status: "applied", writes: "ask_first", writesApplied: false },
      ],
    };
    open("gmail");
    flip("package:p1");
    await act(async () => button("Turn on 1")!.click());
    expect(host.querySelector("[data-offer-result=applied]")).not.toBeNull();
    expect(host.querySelector("[data-offer-mode-not-set]")).toBeNull();
  });

  it("the mode chip is a toggle with a stable name and aria-pressed, 24px tall, with an affordance", () => {
    h.reads[OFFERS] = read(level([offer({ readOnly: false })]), level([]));
    open("gmail");
    const chip = () =>
      host.querySelector<HTMLElement>(
        "button[data-asks-first], button[data-runs-by-itself]"
      )!;
    expect(chip().getAttribute("aria-label")).toBe(
      "Run Offer one without asking"
    );
    expect(chip().getAttribute("aria-pressed")).toBe("false");
    expect(chip().className).toContain("min-h-6");
    expect(chip().querySelectorAll("svg").length).toBe(2);
    act(() => chip().click());
    expect(chip().getAttribute("aria-label")).toBe(
      "Run Offer one without asking"
    );
    expect(chip().getAttribute("aria-pressed")).toBe("true");
  });

  it("a read-only offer's chip is plain text, not a control", () => {
    h.reads[OFFERS] = read(level([offer({})]), level([]));
    open("gmail");
    expect(host.querySelector("[data-runs-by-itself]")!.tagName).toBe("SPAN");
  });
});

describe("results are doors, announced, and a partial failure is said", () => {
  it("Sent for your approval opens the proposal; a turned-on automation opens its page", async () => {
    h.reads[OFFERS] = read(
      level([
        offer({}),
        offer({ id: ID2, name: "Offer two", readOnly: false }),
      ]),
      level([])
    );
    h.mutations[APPLY] = {
      results: [
        { status: "applied" },
        { status: "proposed", proposalId: "p-9" },
      ],
    };
    open("gmail");
    await act(async () => button("Turn on 2")!.click());
    const [applied, proposed] = [
      ...host.querySelectorAll("[data-offer-result]"),
    ];
    act(() => proposed!.querySelector("button")!.click());
    expect(h.pushed).toEqual(["/proposal/p-9"]);
    act(() => applied!.querySelector("button")!.click());
    expect(h.pushed.at(-1)).toBe(`/automations/${ID1}`);
  });

  it("one polite region announces the batch outcome", async () => {
    h.reads[OFFERS] = read(
      level([offer({}), offer({ id: ID2, name: "Offer two" })]),
      level([pkg("p1")])
    );
    h.mutations[APPLY] = {
      results: [
        { status: "applied" },
        { status: "proposed", proposalId: "p-9" },
        { status: "failed", reason: "No." },
      ],
    };
    open("gmail");
    const region = () => host.querySelector("[data-offers-announcement]")!;
    expect(text(region())).toBe("");
    flip("package:p1");
    await act(async () => button("Turn on 3")!.click());
    expect(region().getAttribute("role")).toBe("status");
    expect(text(region())).toBe(
      "1 turned on. 1 sent for your approval. 1 didn’t turn on"
    );
  });

  it("when a row failed, a quiet line says how many, and the failed row stays drawn past the cap", async () => {
    h.reads[OFFERS] = read(
      level([
        offer({ id: ID1 }),
        offer({ id: ID2 }),
        offer({ id: ID3 }),
        offer({ id: ID4 }),
      ]),
      level([])
    );
    h.mutations[APPLY] = {
      results: [
        { status: "applied" },
        { status: "applied" },
        { status: "applied" },
        { status: "failed", reason: "Unreachable." },
      ],
    };
    open("gmail");
    expect(host.querySelector("[data-offers-failed]")).toBeNull();
    await act(async () => button("Turn on 4")!.click());
    expect(host.querySelector("[data-offers-failed]")?.textContent).toBe(
      "1 didn’t turn on: retry it above."
    );
    expect(
      host.querySelector(`[data-offer='automation:${ID4}']`)
    ).not.toBeNull();
  });
});

describe("Not now (decision 6fa8eb11)", () => {
  it("declines the drawn rows not answered yet, closes the section, and the primary is Done", async () => {
    h.reads[OFFERS] = read(
      level([offer({ id: ID1 }), offer({ id: ID2 })]),
      level([pkg("p1"), pkg("p2")])
    );
    h.mutations[DECLINE] = { declined: 3 };
    open("gmail");
    expect(button("Turn on 2")).toBeDefined();
    await act(async () => button("Not now")!.click());
    // The three drawn rows; p2 sits behind Show all and was never seen.
    expect(h.applied).toEqual([
      {
        path: DECLINE,
        input: {
          offers: [
            { kind: "automation", id: ID1 },
            { kind: "automation", id: ID2 },
            { kind: "package", slug: "p1" },
          ],
        },
      },
    ]);
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
    expect(button("Turn on")).toBeUndefined();
    act(() => button("Done")!.click());
    expect(h.pushed).toEqual(["/sources/service/gmail"]);
  });

  it("a Not now that did not save says so with a retry, and the offers stay", async () => {
    h.reads[OFFERS] = read(level([offer({ id: ID1 })]), level([]));
    h.mutations[DECLINE] = new Error("down");
    open("gmail");
    await act(async () => button("Not now")!.click());
    expect(host.textContent).toContain("“Not now” wasn’t saved.");
    expect(host.querySelector("[data-offer]")).not.toBeNull();
    expect(button("Turn on 1")).toBeDefined();
    h.mutations[DECLINE] = { declined: 1 };
    await act(async () => button("Try again")!.click());
    expect(host.querySelector("[data-setup-offers]")).toBeNull();
  });

  it("is not offered once every drawn row is answered", async () => {
    h.reads[OFFERS] = read(level([offer({ id: ID1 })]), level([]));
    h.mutations[APPLY] = { results: [{ status: "applied" }] };
    open("gmail");
    expect(button("Not now")).toBeDefined();
    await act(async () => button("Turn on 1")!.click());
    expect(button("Not now")).toBeUndefined();
  });
});
