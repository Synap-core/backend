import { describe, expect, it } from "vitest";
import {
  afterConnectHref,
  connectStepView,
  installProposalOf,
  readConnectParams,
  backHref,
  capRows,
  createRefusalOf,
  doneHref,
  flowHref,
  withReturn,
  intakesOf,
  gridTools,
  INTAKE_FILTERS,
  offerDoor,
  offerSetupNote,
  offerOpenDoor,
  sameServiceFamily,
  offersView,
  onlySpace,
  packageRefOf,
  readFlow,
  httpUrlOf,
  keyParamOf,
  scratchAnswers,
  scratchCall,
  scratchProblems,
  serviceEntries,
  sourceNameOf,
  sourcesOfIntake,
  stepPosition,
  followOutcomeOf,
  feedFailureOf,
  firstSyncView,
  firstSyncPollMs,
  followAnswer,
  FIRST_SYNC_LATE_MS,
  vaultKeyCall,
  vaultView,
  webhookFormReady,
  API_KEY_FIELD,
  connectTargetOf,
  type OfferInput,
  type ServiceRowInput,
  type SubscriptionInput,
} from "./add-source-model";

const q = (s: string) => new URLSearchParams(s);
const admin = { isPodAdmin: true };
const member = { isPodAdmin: false };

const offer = (o: Partial<OfferInput> & { key: string }): OfferInput => ({
  name: o.key,
  state: "installable",
  connect: "none",
  arrival: "pull",
  intakes: [],
  ...o,
});

describe("the grid: From a tool", () => {
  const tools = [
    offer({
      key: "google",
      name: "Google",
      state: "connected",
      intakes: ["event", "mail", "contact"],
    }),
    offer({ key: "slack", name: "Slack", intakes: ["message"] }),
    offer({
      key: "github",
      name: "GitHub",
      intakes: ["code-activity"],
    }),
    offer({ key: "package:cal-com", name: "Cal.com", intakes: ["booking"] }),
  ];
  const keys = (o: OfferInput[]) => o.map((x) => x.key);

  it("the filter's values are the closed list of intake types, in order", () => {
    expect(INTAKE_FILTERS).toEqual([
      "event",
      "contact",
      "mail",
      "message",
      "booking",
      "transcript",
      "code-activity",
    ]);
  });
  it("with no filter and no words, every tool shows, in the pod's order", () => {
    expect(keys(gridTools(tools, { intake: null, query: "" }))).toEqual([
      "google",
      "slack",
      "github",
      "package:cal-com",
    ]);
  });
  it("a filter chip narrows to the tools that bring that type", () => {
    expect(keys(gridTools(tools, { intake: "mail", query: "" }))).toEqual([
      "google",
    ]);
    expect(keys(gridTools(tools, { intake: "message", query: "" }))).toEqual([
      "slack",
    ]);
    expect(gridTools(tools, { intake: "transcript", query: "" })).toEqual([]);
  });
  it("the search narrows by name or key, case-insensitive, and combines with the chip", () => {
    expect(keys(gridTools(tools, { intake: null, query: " GIT " }))).toEqual([
      "github",
    ]);
    expect(keys(gridTools(tools, { intake: null, query: "cal-com" }))).toEqual([
      "package:cal-com",
    ]);
    expect(gridTools(tools, { intake: "mail", query: "slack" })).toEqual([]);
  });
});

describe("the grid on one service's tools (?service=)", () => {
  const tools = [
    offer({ key: "google-mail", providerId: "google-mail", intakes: ["mail"] }),
    offer({
      key: "google-calendar",
      providerId: "google-calendar",
      intakes: ["event"],
    }),
    offer({ key: "slack", providerId: "slack", intakes: ["message"] }),
  ];
  it("the service page's address opens the grid on that service's family", () => {
    expect(readFlow(q("service=google"), admin)).toEqual({
      step: "grid",
      intent: null,
      service: "google",
    });
    expect(flowHref({ step: "grid", service: "google" })).toBe(
      "/sources/add?service=google"
    );
    const flow = readFlow(q("service=google"), member);
    expect(
      gridTools(tools, {
        intake: flow.intent,
        query: "",
        service: flow.service,
      }).map((o) => o.key)
    ).toEqual(["google-mail", "google-calendar"]);
  });
  it("combines with the chip and the search; no service shows all", () => {
    expect(
      gridTools(tools, { intake: "event", query: "", service: "google" }).map(
        (o) => o.key
      )
    ).toEqual(["google-calendar"]);
    expect(
      gridTools(tools, { intake: null, query: "", service: null })
    ).toHaveLength(3);
    expect(sameServiceFamily("google", "google-mail")).toBe(true);
    expect(sameServiceFamily("google", "Gmail")).toBe(true);
    expect(sameServiceFamily("gmail", "google-mail")).toBe(true);
    expect(sameServiceFamily("slack", "Slack")).toBe(true);
    expect(sameServiceFamily("google", "slack")).toBe(false);
  });
});

describe("the tools half: reading the offers", () => {
  it("keeps the order the pod answered (connected, installed, installable)", () => {
    const offers = [
      offer({ key: "gmail", state: "connected", connect: "broker" }),
      offer({ key: "outlook", state: "installed", connect: "broker" }),
      offer({ key: "package:imap", state: "installable" }),
    ];
    const view = offersView({
      isLoading: false,
      isError: false,
      data: { offers, unavailable: [] },
    });
    expect(view.state === "rows" && view.rows.map((r) => r.key)).toEqual([
      "gmail",
      "outlook",
      "package:imap",
    ]);
  });

  it("a failed read is never an empty list", () => {
    expect(offersView({ isLoading: false, isError: true })).toEqual({
      state: "failed",
    });
    // A refetch that failed over old rows is still a failure.
    expect(
      offersView({
        isLoading: false,
        isError: true,
        data: { offers: [], unavailable: [] },
      }).state
    ).toBe("failed");
    // Every source failed: no list was read at all.
    expect(
      offersView({
        isLoading: false,
        isError: false,
        data: {
          offers: [],
          unavailable: ["installed", "providers", "catalog"],
        },
      }).state
    ).toBe("failed");
    // One source failed and nothing came back: the failure is named, never
    // "No package brings this yet".
    expect(
      offersView({
        isLoading: false,
        isError: false,
        data: { offers: [], unavailable: ["catalog"] },
      })
    ).toEqual({ state: "rows", rows: [], unavailable: ["catalog"] });
  });

  it("empty only when every source answered", () => {
    expect(
      offersView({
        isLoading: false,
        isError: false,
        data: { offers: [], unavailable: [] },
      })
    ).toEqual({ state: "empty" });
    expect(offersView({ isLoading: true, isError: false }).state).toBe(
      "loading"
    );
  });

  it("partly failed keeps its rows and names what failed", () => {
    const view = offersView({
      isLoading: false,
      isError: false,
      data: { offers: [offer({ key: "a" })], unavailable: ["providers"] },
    });
    expect(view).toEqual({
      state: "rows",
      rows: [offer({ key: "a" })],
      unavailable: ["providers"],
    });
  });

  it("caps the rows, order kept, and counts the rest", () => {
    const rows = Array.from({ length: 11 }, (_, i) => i);
    expect(capRows(rows, false)).toEqual({
      shown: [0, 1, 2, 3, 4, 5, 6, 7],
      hidden: 3,
    });
    expect(capRows(rows, true).shown).toHaveLength(11);
    expect(capRows([1, 2], false)).toEqual({ shown: [1, 2], hidden: 0 });
  });
});

describe("the door of each offer", () => {
  it("an installable offer's door is the Marketplace modal on its package", () => {
    const door = offerDoor(
      offer({ key: "gmail", packageSlug: "gmail-sync", connect: "broker" }),
      "mail"
    );
    expect(door.kind).toBe("market");
    if (door.kind !== "market") return;
    expect(door.entry).toEqual({ kind: "capability", slug: "gmail-sync" });
    // No provider named yet: back on the grid, read again after the install.
    expect(door.then).toEqual({
      kind: "step",
      href: "/sources/add?intent=mail",
    });
    // Nothing to connect once installed: where it shows.
    const none = offerDoor(offer({ key: "x", packageSlug: "x" }), "event");
    expect(none.kind === "market" && none.then).toEqual({
      kind: "open",
      href: "/sources?kind=event",
    });
  });

  it("after the install, a broker offer goes on to its connect step", () => {
    const door = offerDoor(
      offer({
        key: "gmail",
        packageSlug: "acme/gmail-sync",
        providerId: "google-mail",
        connect: "broker",
      }),
      "mail"
    );
    expect(door).toEqual({
      kind: "market",
      entry: { kind: "capability", source: "acme", slug: "gmail-sync" },
      then: {
        kind: "step",
        href: "/sources/add?intent=mail&step=service&service=google-mail",
      },
    });
  });

  it("the GitHub tile goes to the connect step, connected or not", () => {
    const github = offer({
      key: "github",
      providerId: "github",
      connect: "broker",
      intakes: ["code-activity"],
    });
    const step = {
      kind: "step",
      href: "/sources/add?intent=code-activity&step=service&service=github",
    };
    expect(
      offerDoor({ ...github, state: "installed" }, "code-activity")
    ).toEqual(step);
    expect(
      offerDoor({ ...github, state: "connected" }, "code-activity")
    ).toEqual({ ...step, href: `${step.href}&add=1` });
  });

  it("an installed vault offer opens the vault step", () => {
    expect(
      offerDoor(
        offer({ key: "stripe", state: "installed", connect: "vault" }),
        "booking"
      )
    ).toEqual({
      kind: "step",
      href: "/sources/add?intent=booking&step=vault&service=stripe",
    });
  });

  it("a connected tool opens its page (a connection is added there, never a second source), else the list", () => {
    expect(
      offerDoor(
        offer({ key: "g", state: "connected", connectionId: "c 1" }),
        "mail"
      )
    ).toEqual({ kind: "open", href: "/sources/c%201" });
    // The chip's type narrows the list; with no chip, the whole list.
    expect(offerDoor(offer({ key: "g", state: "connected" }), "event")).toEqual(
      { kind: "open", href: "/sources?kind=event" }
    );
    expect(offerDoor(offer({ key: "g", state: "connected" }), null)).toEqual({
      kind: "open",
      href: "/sources",
    });
    // A key-connected tool, or one with nothing to connect, still opens its page.
    for (const connect of ["vault", "none"] as const) {
      expect(
        offerDoor(
          offer({
            key: "g",
            state: "connected",
            connect,
            providerId: "google",
            connectionId: "c1",
          }),
          null
        )
      ).toEqual({ kind: "open", href: "/sources/c1" });
    }
  });

  it("a connected broker tile adds another account, with Open as its second door", () => {
    const google = offer({
      key: "google",
      state: "connected",
      connect: "broker",
      providerId: "google",
      connectionId: "c1",
    });
    expect(offerDoor(google, "mail")).toEqual({
      kind: "step",
      href: "/sources/add?intent=mail&step=service&service=google&add=1",
    });
    expect(offerOpenDoor(google, "mail")).toEqual({
      kind: "open",
      href: "/sources/c1",
    });
    // No connection id named: Open is the list, on the chip's type.
    expect(
      offerOpenDoor({ ...google, connectionId: undefined }, "mail")
    ).toEqual({
      kind: "open",
      href: "/sources?kind=mail",
    });
    // One door for every other tile.
    for (const o of [
      { ...google, state: "installed" as const },
      { ...google, connect: "vault" as const },
      { ...google, providerId: undefined },
    ]) {
      expect(offerOpenDoor(o, null)).toBeNull();
    }
  });

  it("an installed broker offer with no provider cannot connect here", () => {
    expect(
      offerDoor(
        offer({ key: "x", state: "installed", connect: "broker" }),
        "mail"
      )
    ).toEqual({ kind: "open", href: sourcesOfIntake("mail") });
  });

  it("reads a package id, source-qualified or bare", () => {
    expect(packageRefOf("imap")).toEqual({ kind: "capability", slug: "imap" });
    expect(packageRefOf("acme/imap")).toEqual({
      kind: "capability",
      source: "acme",
      slug: "imap",
    });
  });
});

describe("a tool the pod cannot connect yet (not_offered)", () => {
  const spotify = offer({
    key: "spotify",
    providerId: "spotify",
    state: "not_offered",
    connect: "broker",
  });

  it("an admin is told what to do, a member that a pod admin does it", () => {
    expect(offerSetupNote(spotify, true)).toBe("admin");
    expect(offerSetupNote(spotify, false)).toBe("member");
  });

  it("has no connect step, unlike the same tool installed", () => {
    expect(offerDoor(spotify, null)).toEqual({
      kind: "open",
      href: "/sources",
    });
    expect(offerDoor({ ...spotify, state: "installed" }, null).kind).toBe(
      "step"
    );
    expect(offerSetupNote({ ...spotify, state: "installed" }, true)).toBeNull();
  });
});

describe("the grid: From an address", () => {
  it("a pod admin takes any of the three answers", () => {
    expect(scratchAnswers(true, "mail")).toEqual([
      {
        way: "webhook",
        refused: false,
        href: "/sources/add?intent=mail&step=webhook",
      },
      {
        way: "feed",
        refused: false,
        href: "/sources/add?intent=mail&step=feed",
      },
      { way: "api", refused: false, href: "/sources/add?intent=mail&step=api" },
    ]);
  });
  it("a member sees all three refused, with no door", () => {
    const answers = scratchAnswers(false, null);
    expect(answers.map((a) => a.way)).toEqual(["webhook", "feed", "api"]);
    expect(answers.every((a) => a.refused && !("href" in a))).toBe(true);
  });
  it("a member's address naming an answer reads as the grid, where they see it refused", () => {
    for (const step of ["webhook", "feed", "api"]) {
      expect(readFlow(q(`intent=mail&step=${step}`), member)).toEqual({
        step: "grid",
        intent: "mail",
        service: null,
      });
    }
  });
});

describe("the flow in the address", () => {
  it("round-trips intent and step", () => {
    const flows = [
      { step: "grid", intent: null, service: null },
      { step: "grid", intent: "mail", service: null },
      { step: "service", intent: "mail", service: "google-mail" },
      { step: "vault", intent: "event", service: "package:x" },
      { step: "webhook", intent: "message", service: null },
      { step: "feed", intent: null, service: null },
      { step: "api", intent: "contact", service: null },
      { step: "done", intent: "mail", service: "google" },
      { step: "synced", intent: null, service: "cfg-1" },
      { step: "synced", intent: "mail", service: "cfg-2" },
    ] as const;
    for (const flow of flows) {
      const href = flowHref(flow);
      expect(readFlow(q(href.split("?")[1] ?? ""), admin)).toEqual(flow);
    }
  });
  it("the grid is the bare address, its chip the intent alone", () => {
    expect(flowHref({ step: "grid" })).toBe("/sources/add");
    expect(flowHref({ step: "grid", intent: "mail" })).toBe(
      "/sources/add?intent=mail"
    );
  });
  it("reads an alias as its intake type and drops an unknown one", () => {
    expect(readFlow(q("intent=email.thread"), admin).intent).toBe("mail");
    expect(readFlow(q("intent=bogus"), admin)).toEqual({
      step: "grid",
      intent: null,
      service: null,
    });
  });
  it("falls back to the grid on a missing service or an unknown or retired step", () => {
    expect(readFlow(q("intent=mail&step=service"), admin)).toEqual({
      step: "grid",
      intent: "mail",
      service: null,
    });
    expect(readFlow(q("step=done"), admin).step).toBe("grid");
    expect(readFlow(q("step=bogus&service=x"), admin).step).toBe("grid");
    // The type-first steps are retired: an old address lands on the grid.
    for (const old of ["intent", "offers", "scratch"]) {
      expect(readFlow(q(`intent=mail&step=${old}`), admin)).toEqual({
        step: "grid",
        intent: "mail",
        service: null,
      });
    }
    expect(readFlow(q(""), admin).step).toBe("grid");
  });
  it("a member's own service steps read as written", () => {
    expect(readFlow(q("intent=mail&step=service&service=g"), member)).toEqual({
      step: "service",
      intent: "mail",
      service: "g",
    });
  });
  it("Back goes to the grid, its chip kept; the grid goes to the list", () => {
    expect(backHref(readFlow(q("intent=mail"), admin))).toBe("/sources");
    expect(backHref(readFlow(q("intent=mail&step=webhook"), admin))).toBe(
      "/sources/add?intent=mail"
    );
    expect(backHref(readFlow(q("step=feed"), admin))).toBe("/sources/add");
    expect(
      backHref(readFlow(q("intent=mail&step=service&service=g"), admin))
    ).toBe("/sources/add?intent=mail");
  });
  it("numbers the steps: choose, connect, done", () => {
    expect(stepPosition("grid")).toEqual({ n: 1, total: 3 });
    for (const step of [
      "service",
      "vault",
      "feed",
      "api",
      "webhook",
    ] as const) {
      expect(stepPosition(step)).toEqual({ n: 2, total: 3 });
    }
    expect(stepPosition("done")).toEqual({ n: 3, total: 3 });
    expect(stepPosition("minted")).toEqual({ n: 3, total: 3 });
  });
});

describe("the landing and the webhook form", () => {
  const rows: ServiceRowInput[] = [
    {
      id: "gmail",
      sourceName: "Gmail",
      connected: true,
      connectionId: "c1",
      syncKinds: [{ kind: "email.thread" }, { kind: "event" }],
    },
    { id: "gmail", sourceName: "duplicate", connected: false },
  ];
  it("resolves aliases and orders what comes in by the closed list", () => {
    expect(intakesOf([{ kind: "email.thread" }, { kind: "event" }])).toEqual([
      "event",
      "mail",
    ]);
    expect(intakesOf(undefined)).toEqual([]);
    expect(serviceEntries(rows)).toEqual([
      {
        id: "gmail",
        name: "Gmail",
        connectionId: "c1",
        intakes: ["event", "mail"],
      },
    ]);
  });
  it("opens the connection, else the list", () => {
    expect(doneHref({ kind: "service", connectionId: "a b" })).toBe(
      "/sources/a%20b"
    );
    expect(doneHref({ kind: "service", connectionId: null })).toBe("/sources");
    expect(doneHref({ kind: "webhook", sourceId: "s-1" })).toBe("/sources/s-1");
    expect(doneHref({ kind: "webhook", sourceId: null })).toBe("/sources");
  });
  it("needs a name and a space", () => {
    expect(webhookFormReady("  ", "w")).toBe(false);
    expect(webhookFormReady("GitHub", "")).toBe(false);
    expect(webhookFormReady("GitHub", "w")).toBe(true);
  });
  it("names the refusal by code", () => {
    expect(createRefusalOf("FORBIDDEN")).toBe("forbidden");
    expect(createRefusalOf("CONFLICT")).toBe("conflict");
    expect(createRefusalOf("INTERNAL_SERVER_ERROR")).toBe("other");
    expect(createRefusalOf(undefined)).toBe("other");
  });
  it("pre-picks only a single space", () => {
    expect(onlySpace([{ id: "a" }])).toBe("a");
    expect(onlySpace([{ id: "a" }, { id: "b" }])).toBeNull();
    expect(onlySpace([])).toBeNull();
  });
});

describe("step 3: a package that connects with a key", () => {
  const KEY = "re_live_PLAIN-KEY-0001";
  const read = (offers: OfferInput[], unavailable: any[] = []) => ({
    isLoading: false,
    isError: false,
    data: { offers, unavailable },
  });
  const resend = offer({
    key: "resend",
    name: "Resend",
    state: "installed",
    connect: "vault",
    capabilityId: "cap-1",
  });

  it("the vault step reads from the grid's list: it needs no chip", () => {
    expect(readFlow(q("step=vault&service=resend"), admin)).toEqual({
      step: "vault",
      intent: null,
      service: "resend",
    });
    expect(
      readFlow(q("intent=mail&step=vault&service=resend"), member)
    ).toEqual({ step: "vault", intent: "mail", service: "resend" });
  });

  it("asks for a key only for an installed package that connects with one", () => {
    expect(vaultView(read([resend]), "resend")).toEqual({
      state: "ready",
      offer: { capabilityId: "cap-1", name: "Resend" },
    });
    expect(
      vaultView(read([{ ...resend, state: "connected" }]), "resend")
    ).toEqual({ state: "connected" });
    expect(
      vaultView(read([{ ...resend, connect: "broker" }]), "resend").state
    ).toBe("gone");
    expect(
      vaultView(read([{ ...resend, capabilityId: undefined }]), "resend").state
    ).toBe("gone");
    expect(vaultView(read([]), "resend").state).toBe("gone");
  });

  it("a failed read is failed, never gone", () => {
    expect(vaultView({ isLoading: false, isError: true }, "resend").state).toBe(
      "failed"
    );
    expect(vaultView(read([], ["installed"]), "resend").state).toBe("failed");
    expect(vaultView({ isLoading: true, isError: false }, "resend").state).toBe(
      "loading"
    );
  });

  it("names the key with the package's own declared param and its steps", () => {
    const cards = [
      { id: "other", installParams: [{ name: "token", secret: true }] },
      {
        id: "cap-1",
        installParams: [
          { name: "region", label: "Region" },
          {
            name: "api_key",
            label: "Resend API key",
            secret: true,
            obtain: {
              url: "https://resend.com/api-keys",
              steps: ["Open API keys", "  ", "Create a key"],
            },
          },
        ],
      },
    ];
    expect(keyParamOf(cards, "cap-1")).toEqual({
      label: "Resend API key",
      description: null,
      obtain: {
        url: "https://resend.com/api-keys",
        steps: ["Open API keys", "Create a key"],
      },
    });
    // No label: the param's name, humanized; an http page is not offered.
    expect(
      keyParamOf(
        [
          {
            id: "cap-1",
            installParams: [
              {
                name: "api_key",
                secret: true,
                obtain: { url: "http://x.test", steps: [] },
              },
            ],
          },
        ],
        "cap-1"
      )
    ).toEqual({ label: "API key", description: null, obtain: null });
    expect(keyParamOf(cards, "cap-404")).toBeNull();
  });

  it("sends credentials.add the package and the key, and nothing derived from it", () => {
    const call = vaultKeyCall(
      { capabilityId: "cap-1", name: "Resend" },
      ` ${KEY}\n`
    );
    expect(call).toEqual({
      capabilityId: "cap-1",
      label: "Resend",
      value: KEY,
    });
    expect(Object.keys(call!).sort()).toEqual([
      "capabilityId",
      "label",
      "value",
    ]);
    // The key rides only in `value`.
    const { value, ...rest } = call!;
    expect(JSON.stringify(rest)).not.toContain(KEY);
    expect(
      vaultKeyCall({ capabilityId: "cap-1", name: "Resend" }, "  ")
    ).toBeNull();
  });

  it("lands on the new source's page, never with the key in the address", () => {
    const href = doneHref({ kind: "source", sourceId: "sec-1" });
    expect(href).toBe("/sources/sec-1");
    expect(href).not.toContain(KEY);
  });
});

describe("from scratch: a feed, a JSON API", () => {
  const KEY = "sk-PLAIN-0002";
  it("reads an http(s) address, nothing else", () => {
    expect(httpUrlOf(" https://blog.test/feed ")).toBe(
      "https://blog.test/feed"
    );
    expect(httpUrlOf("ftp://x.test")).toBeNull();
    expect(httpUrlOf("blog.test")).toBeNull();
    expect(httpUrlOf("")).toBeNull();
  });

  it("names the source by its address without the scheme", () => {
    expect(
      sourceNameOf("https://api.github.com/repos/OWASP/ASVS/releases/")
    ).toBe("api.github.com/repos/OWASP/ASVS/releases");
  });

  it("a feed is rss-direct with its address and the space", () => {
    expect(
      scratchCall("feed", { url: "https://blog.test/feed", workspaceId: "w1" })
    ).toEqual({
      providerType: "rss-direct",
      name: "blog.test/feed",
      config: { url: "https://blog.test/feed" },
      workspaceId: "w1",
    });
  });

  it("a keyless JSON API is http-api with only its address (no mapping, no secret)", () => {
    expect(
      scratchCall("api", {
        url: "https://www.cisa.gov/kev.json",
        key: "  ",
        workspaceId: "w1",
      })
    ).toEqual({
      providerType: "http-api",
      name: "www.cisa.gov/kev.json",
      config: { endpoint: "https://www.cisa.gov/kev.json" },
      workspaceId: "w1",
    });
  });

  it("an API key goes in secrets (to the vault), never in the config", () => {
    const call = scratchCall("api", {
      url: "https://api.test/items",
      key: KEY,
      workspaceId: "w1",
    })!;
    expect(call.secrets).toEqual([
      { field: API_KEY_FIELD, value: `Bearer ${KEY}` },
    ]);
    expect(JSON.stringify(call.config)).not.toContain(KEY);
    expect(call.name).not.toContain(KEY);
  });

  it("is not sent until the address and the space are given; says which", () => {
    expect(scratchCall("feed", { url: "nope", workspaceId: "w1" })).toBeNull();
    expect(
      scratchCall("api", { url: "https://a.test", workspaceId: "" })
    ).toBeNull();
    expect(scratchProblems({ url: "nope", workspaceId: "" })).toEqual([
      "url",
      "space",
    ]);
    expect(
      scratchProblems({ url: "https://a.test", workspaceId: "w1" })
    ).toEqual([]);
  });

  it("a followed source lands on its first sync; an unreachable one keeps the reason", () => {
    expect(
      followOutcomeOf(null, { status: "followed", sourceConfigId: "cfg-1" })
    ).toEqual({
      state: "followed",
      href: "/sources/add?step=synced&service=cfg-1",
    });
    expect(
      followOutcomeOf("mail", {
        status: "followed",
        sourceConfigId: "cfg-1",
      })
    ).toEqual({
      state: "followed",
      href: "/sources/add?intent=mail&step=synced&service=cfg-1",
    });
    expect(
      followOutcomeOf(null, {
        status: "unreachable",
        error: " This address is not an RSS or Atom feed ",
      })
    ).toEqual({
      state: "unreachable",
      detail: "This address is not an RSS or Atom feed",
    });
    expect(followOutcomeOf(null, { status: "unreachable" })).toEqual({
      state: "unreachable",
      detail: null,
    });
  });

  it("a pod with no vault key is its own refusal (the words name the fix)", () => {
    expect(createRefusalOf("PRECONDITION_FAILED")).toBe("noVault");
  });

  it("a member never reaches the feed or API form", () => {
    for (const step of ["feed", "api"]) {
      expect(readFlow(q(`step=${step}`), member).step).toBe("grid");
    }
  });
});

describe("the first sync, as the done step says it", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const sub = (o: Partial<SubscriptionInput> = {}): SubscriptionInput => ({
    status: "active",
    lastFetchedAt: null,
    errorMessage: null,
    createdAt: "2026-12-22T11:59:30Z",
    ...o,
  });
  const read = (data?: SubscriptionInput[], isError = false) => ({
    isLoading: false,
    isError,
    data,
  });

  it("a failed read is never an empty one", () => {
    expect(firstSyncView(read(undefined, true), now)).toEqual({
      state: "readFailed",
    });
    expect(firstSyncView({ isLoading: true, isError: false }, now)).toEqual({
      state: "loading",
    });
  });

  it("no subscription is said as such, not as running", () => {
    expect(firstSyncView(read([]), now)).toEqual({ state: "notFollowed" });
  });

  it("running until a check is recorded, late after two minutes", () => {
    expect(firstSyncView(read([sub()]), now)).toEqual({ state: "running" });
    const old = sub({
      createdAt: new Date(now.getTime() - FIRST_SYNC_LATE_MS - 1).toISOString(),
    });
    expect(firstSyncView(read([old]), now)).toEqual({ state: "late" });
  });

  it("ran: carries when", () => {
    expect(
      firstSyncView(read([sub({ lastFetchedAt: "2026-12-22T11:59:40Z" })]), now)
    ).toEqual({ state: "synced", at: new Date("2026-12-22T11:59:40Z") });
  });

  it("failed: carries the pod's reason, trimmed, or null", () => {
    expect(
      firstSyncView(
        read([sub({ status: "error", errorMessage: " Fetch: 404 " })]),
        now
      )
    ).toEqual({ state: "failed", detail: "Fetch: 404", retrying: false });
    expect(firstSyncView(read([sub({ status: "error" })]), now)).toEqual({
      state: "failed",
      detail: null,
      retrying: false,
    });
  });

  it("a first check that failed for now says why, though it stays active", () => {
    expect(
      firstSyncView(read([sub({ errorMessage: "Fetch: 503" })]), now)
    ).toEqual({ state: "failed", detail: "Fetch: 503", retrying: true });
  });

  it("names a feed's failure from the pod's own line, never a guess", () => {
    const of = feedFailureOf;
    expect(of("Fetch: The feed answered: 429 Too Many Requests")).toBe(
      "rateLimited"
    );
    expect(of("Fetch: The feed answered: 404 Not Found")).toBe("notFound");
    expect(of("HTTP 410 Gone")).toBe("notFound");
    expect(of("status code 403")).toBe("refused");
    expect(of("Fetch: The feed answered: 502 Bad Gateway")).toBe("serverError");
    expect(of("getaddrinfo ENOTFOUND feeds.example")).toBe("unreachable");
    // A number that is not a status is not read as one; words stay words.
    expect(of("The feed has 404 items")).toBeNull();
    expect(of("The feed address no longer exists.")).toBeNull();
    expect(of(null)).toBeNull();
  });

  it("a failure outranks an earlier success; paused says no check will run", () => {
    expect(
      firstSyncView(
        read([
          sub({
            status: "error",
            errorMessage: "x",
            lastFetchedAt: "2026-12-22T11:59:40Z",
          }),
        ]),
        now
      ).state
    ).toBe("failed");
    expect(firstSyncView(read([sub({ status: "paused" })]), now)).toEqual({
      state: "paused",
    });
  });

  it("only a running sync is asked about again", () => {
    expect(firstSyncPollMs({ state: "running" })).toBe(2000);
    for (const state of [
      "late",
      "paused",
      "readFailed",
      "notFollowed",
    ] as const)
      expect(firstSyncPollMs({ state })).toBe(false);
  });

  it("the step is the last, and Back never re-adds the source", () => {
    expect(stepPosition("synced")).toEqual({ n: 3, total: 3 });
    expect(backHref(readFlow(q("step=synced&service=cfg-1"), admin))).toBe(
      "/sources"
    );
  });
});

// ─── The connect step's link (ported from the retired /accounts landing) ──

const SESSION = "11111111-1111-4111-8111-111111111111";
const PROPOSAL = "22222222-2222-4222-8222-222222222222";

describe("readConnectParams", () => {
  it("session + label + fp name the whole owed slot to answer", () => {
    const p = readConnectParams(
      q(`session=${SESSION}&label=Mail&fp=abc123&return=%2Fsources`)
    );
    expect(p.ask).toEqual({
      sessionId: SESSION,
      expectedLabel: "Mail",
      askFingerprint: "abc123",
    });
  });

  it("the older `ask` name still reads as the session", () => {
    expect(
      readConnectParams(q(`ask=${SESSION}&label=Mail&fp=abc123`)).ask?.sessionId
    ).toBe(SESSION);
  });

  it("a session alone, or a part missing, answers nothing", () => {
    expect(readConnectParams(q(`session=${SESSION}`)).ask).toBeNull();
    expect(
      readConnectParams(q(`session=${SESSION}&label=Mail`)).ask
    ).toBeNull();
    expect(readConnectParams(q("label=Mail&fp=abc")).ask).toBeNull();
  });

  it("proposal is read only when it is an id", () => {
    expect(readConnectParams(q(`proposal=${PROPOSAL}`)).proposalId).toBe(
      PROPOSAL
    );
    expect(readConnectParams(q("proposal=not-an-id")).proposalId).toBeNull();
  });

  it("return keeps a path this console serves", () => {
    expect(readConnectParams(q("return=%2Fsources")).returnTo).toBe("/sources");
    expect(readConnectParams(q("return=%2Fwelcome")).returnTo).toBe("/welcome");
  });

  it("return drops an absolute, protocol-relative or unserved address", () => {
    for (const bad of [
      "https://evil.example/x",
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
      "/chat/1",
    ]) {
      expect(
        readConnectParams(q(`return=${encodeURIComponent(bad)}`)).returnTo
      ).toBeNull();
    }
  });
});

describe("afterConnectHref", () => {
  it("goes back where the person came from when the link says so", () => {
    expect(afterConnectHref({ intent: null }, "slack", "/welcome")).toBe(
      "/welcome"
    );
  });
  it("else to the done step of that service", () => {
    expect(afterConnectHref({ intent: null }, "slack", null)).toBe(
      flowHref({ step: "done", service: "slack", intent: null })
    );
  });
  it("carries the account an added sign-in landed, so the step names it", () => {
    const href = afterConnectHref({ intent: null, add: true }, "gmail", null, {
      connectionId: "conn-new",
      replaces: null,
    });
    const flow = readFlow(new URL(href, "https://p.test").searchParams, {
      isPodAdmin: false,
    });
    expect(flow).toMatchObject({
      step: "done",
      service: "gmail",
      add: true,
      connection: "conn-new",
    });
    expect(flow.reconnected).toBeUndefined();
  });
  it("marks a reconnect as one", () => {
    const href = afterConnectHref({ intent: null }, "gmail", null, {
      connectionId: "conn-new",
      replaces: "conn-old",
    });
    expect(
      readFlow(new URL(href, "https://p.test").searchParams, {
        isPodAdmin: false,
      })
    ).toMatchObject({ connection: "conn-new", reconnected: true });
  });
  it("a first connect carries no account: there is only one", () => {
    expect(
      afterConnectHref({ intent: null }, "gmail", null, {
        connectionId: "conn-new",
        replaces: null,
      })
    ).toBe(flowHref({ step: "done", service: "gmail", intent: null }));
  });
  it("reads an account id only on the done step, and only a plain one", () => {
    const read = (q: string) =>
      readFlow(new URLSearchParams(q), { isPodAdmin: false });
    expect(read("step=service&service=gmail&connection=c1")).not.toHaveProperty(
      "connection"
    );
    expect(read("step=done&service=gmail&connection=a%20b")).not.toHaveProperty(
      "connection"
    );
    expect(read("step=done&service=gmail&connection=c1")).toMatchObject({
      connection: "c1",
    });
  });
});

describe("connectStepView", () => {
  const connectView = { kind: "connect" } as never;
  it("an undecided install shows its approval card", () => {
    expect(
      connectStepView({
        proposalId: PROPOSAL,
        install: { state: "read", status: "pending" },
        connect: connectView,
      })
    ).toEqual({ kind: "approve", proposalId: PROPOSAL });
  });
  it("a proposal still being read or failed shows the card too, never the connect", () => {
    for (const install of [
      { state: "loading" },
      { state: "failed" },
    ] as const) {
      expect(
        connectStepView({ proposalId: PROPOSAL, install, connect: connectView })
          .kind
      ).toBe("approve");
    }
  });
  it("an approved install moves on to connect; a declined one says so", () => {
    expect(
      connectStepView({
        proposalId: PROPOSAL,
        install: { state: "read", status: "approved" },
        connect: connectView,
      }).kind
    ).toBe("connect");
    expect(
      connectStepView({
        proposalId: PROPOSAL,
        install: { state: "read", status: "rejected" },
        connect: connectView,
      })
    ).toEqual({ kind: "declined", proposalId: PROPOSAL });
  });
  it("the account's own waiting install shows its card with no link param", () => {
    expect(
      connectStepView({
        proposalId: null,
        install: { state: "none" },
        connect: { kind: "pending_install", proposalIds: [PROPOSAL] } as never,
      })
    ).toEqual({ kind: "approve", proposalId: PROPOSAL });
  });
  it("installProposalOf: link first, then the row, then the one seen", () => {
    const row = { kind: "pending_install", proposalIds: ["row"] } as never;
    expect(
      installProposalOf({ proposalId: "link", connect: row, seen: "s" })
    ).toBe("link");
    expect(
      installProposalOf({ proposalId: null, connect: row, seen: "s" })
    ).toBe("row");
    expect(
      installProposalOf({ proposalId: null, connect: null, seen: "s" })
    ).toBe("s");
  });
});

describe("Follow events", () => {
  it("GitHub's grid offers a pod admin the follow step; a member is refused with no door", () => {
    expect(followAnswer("github", true, null)).toEqual({
      service: "github",
      refused: false,
      href: "/sources/add?step=follow&service=github",
    });
    expect(followAnswer("github", false, null)).toEqual({
      service: "github",
      refused: true,
    });
  });

  it("no other service, and no service at all, offers it", () => {
    expect(followAnswer("slack", true, null)).toBeNull();
    expect(followAnswer(null, true, null)).toBeNull();
  });

  it("the follow step is a pod admin's and needs GitHub", () => {
    expect(readFlow(q("step=follow&service=github"), admin)).toEqual({
      step: "follow",
      intent: null,
      service: "github",
    });
    expect(readFlow(q("step=follow&service=github"), member).step).toBe("grid");
    expect(readFlow(q("step=follow&service=slack"), admin).step).toBe("grid");
    expect(readFlow(q("step=follow"), admin).step).toBe("grid");
  });

  it("Back from the follow step returns to GitHub's tools", () => {
    expect(backHref({ step: "follow", intent: null, service: "github" })).toBe(
      "/sources/add?service=github"
    );
    expect(stepPosition("follow")).toEqual({ n: 2, total: 3 });
  });
});

describe("one record kind (?intake=record.<kind>)", () => {
  const tools = [
    offer({ key: "tunes", intakes: ["record"], recordKinds: ["playlist"] }),
    offer({ key: "books", intakes: ["record"], recordKinds: ["book"] }),
    offer({ key: "slack", intakes: ["message"], recordKinds: [] }),
  ];
  it("keeps the whole key, from the link and through the steps", () => {
    const flow = readFlow(q("intake=record.playlist"), admin);
    expect(flow.intent).toBe("record.playlist");
    const door = offerDoor(
      offer({
        key: "tunes",
        state: "installed",
        connect: "broker",
        providerId: "tunes",
      }),
      flow.intent
    );
    const href = "href" in door ? door.href : "";
    expect(href).toContain("intent=record.playlist");
    expect(readFlow(q(href.split("?")[1]!), admin).intent).toBe(
      "record.playlist"
    );
  });
  it("keeps the page to come back to from step to step", () => {
    const back = "/workspaces/w1?tab=home";
    for (const href of [
      flowHref({ step: "grid" }),
      flowHref({
        step: "service",
        service: "tunes",
        intent: "record.playlist",
      }),
    ]) {
      const query = withReturn(href, back).split("?").slice(1).join("?");
      expect(readConnectParams(q(query)).returnTo).toBe(back);
    }
    expect(withReturn("/sources/add", null)).toBe("/sources/add");
  });
  it("drops a key that names no kind", () => {
    expect(readFlow(q("intake=record."), admin).intent).toBeNull();
  });
  it("shows only the tools that bring the kind", () => {
    expect(
      gridTools(tools, { intake: "record.playlist", query: "" }).map(
        (o) => o.key
      )
    ).toEqual(["tunes"]);
  });
  it("opens the Sources list on the type, which is all it filters by", () => {
    expect(sourcesOfIntake("record.playlist")).toBe("/sources?kind=record");
  });
});

describe("the connect step of a service page's family", () => {
  it("opens the one provider of the family", () => {
    expect(connectTargetOf("google", ["google-mail", "slack"])).toBe(
      "google-mail"
    );
  });
  it("opens a provider named as asked, whatever its family holds", () => {
    expect(connectTargetOf("google", ["google-mail", "google"])).toBe("google");
    expect(connectTargetOf("google-mail", ["google-mail", "google"])).toBe(
      "google-mail"
    );
  });
  it("is the grid's when the family holds several providers, or none", () => {
    expect(
      connectTargetOf("google", ["google-mail", "google-calendar"])
    ).toBeNull();
    expect(connectTargetOf("google", ["slack"])).toBeNull();
  });
  it("leaves the name while the providers are unread, and for a code host", () => {
    expect(connectTargetOf("google", null)).toBe("google");
    expect(connectTargetOf("github", ["slack"])).toBe("github");
  });
});

describe("adding another account (add=1)", () => {
  it("is read, kept in the address and carried to the done step", () => {
    const flow = readFlow(q("step=service&service=slack&add=1"), admin);
    expect(flow.add).toBe(true);
    expect(flowHref(flow)).toBe(
      "/sources/add?step=service&service=slack&add=1"
    );
    expect(afterConnectHref(flow, "slack", null)).toBe(
      "/sources/add?step=done&service=slack&add=1"
    );
    expect(readFlow(q("step=done&service=slack&add=1"), admin).add).toBe(true);
    expect(
      readFlow(q("step=service&service=slack"), admin).add
    ).toBeUndefined();
  });
  it("a reconnect link names the connection it replaces", () => {
    expect(readConnectParams(q("replaces=brk-1")).replaces).toBe("brk-1");
    expect(readConnectParams(q("")).replaces).toBeUndefined();
  });
});

describe("an app's way back", () => {
  const URL_ = "https://menteo.example/after";

  it("`return` (https) + `app` is read as the app's, never as a path", () => {
    const p = readConnectParams(
      q(`return=${encodeURIComponent(URL_)}&app=app_1`)
    );
    expect(p.appReturn).toEqual({ app: "app_1", url: URL_ });
    expect(p.returnTo).toBeNull();
  });

  it("is dropped without an app id, with a bad one, or when not https", () => {
    const enc = encodeURIComponent(URL_);
    expect(readConnectParams(q(`return=${enc}`)).appReturn).toBeNull();
    expect(
      readConnectParams(q(`return=${enc}&app=a%20b`)).appReturn
    ).toBeNull();
    expect(
      readConnectParams(
        q(`return=${encodeURIComponent("http://menteo.example/")}&app=app_1`)
      ).appReturn
    ).toBeNull();
    expect(
      readConnectParams(q(`return=%2F%2Fevil.example&app=app_1`)).appReturn
    ).toBeNull();
  });

  it("a same-site path wins: an app address is not read beside it", () => {
    const p = readConnectParams(q("return=%2Fsources&app=app_1"));
    expect(p.returnTo).toBe("/sources");
    expect(p.appReturn).toBeNull();
  });

  it("withReturn carries the app's address through the steps", () => {
    const href = withReturn("/sources/add?step=grid", null, {
      app: "app_1",
      url: URL_,
    });
    const u = new URL(href, "http://x");
    expect(u.searchParams.get("return")).toBe(URL_);
    expect(u.searchParams.get("app")).toBe("app_1");
    expect(withReturn("/sources/add", null, null)).toBe("/sources/add");
  });
});
