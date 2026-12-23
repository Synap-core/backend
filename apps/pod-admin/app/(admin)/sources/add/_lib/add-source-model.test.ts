import { describe, expect, it } from "vitest";
import {
  backHref,
  capRows,
  createRefusalOf,
  doneHref,
  flowHref,
  intakesOf,
  intentRows,
  offerDoor,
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
  firstSyncView,
  firstSyncPollMs,
  FIRST_SYNC_LATE_MS,
  vaultKeyCall,
  vaultView,
  webhookFormReady,
  API_KEY_FIELD,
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
  ...o,
});

describe("step 1: what do you want to bring in", () => {
  const NAMES = {
    event: "Events",
    contact: "Contacts",
    mail: "Mail",
    message: "Messages",
    booking: "Bookings",
    transcript: "Transcripts",
    "code-activity": "Code activity",
  };
  it("one row per intake type, in the closed list's order", () => {
    expect(intentRows("", NAMES)).toEqual([
      "event",
      "contact",
      "mail",
      "message",
      "booking",
      "transcript",
      "code-activity",
    ]);
  });
  it("searches the words on screen, case-insensitive", () => {
    expect(intentRows("BOOK", NAMES)).toEqual(["booking"]);
    expect(intentRows("  mess ", NAMES)).toEqual(["message"]);
    expect(intentRows("zzz", NAMES)).toEqual([]);
  });
});

describe("step 2: who brings it", () => {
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
    // No provider named yet: back on step 2, read again after the install.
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

  it("a connected offer opens its connection, else the list on its intake", () => {
    expect(
      offerDoor(
        offer({ key: "g", state: "connected", connectionId: "c 1" }),
        "mail"
      )
    ).toEqual({ kind: "open", href: "/sources/c%201" });
    expect(offerDoor(offer({ key: "g", state: "connected" }), "event")).toEqual(
      { kind: "open", href: "/sources?kind=event" }
    );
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

describe("from scratch", () => {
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
  it("a member's address naming an answer reads as the question", () => {
    for (const step of ["webhook", "feed", "api"]) {
      expect(readFlow(q(`intent=mail&step=${step}`), member)).toEqual({
        step: "scratch",
        intent: "mail",
        service: null,
      });
    }
  });
});

describe("the flow in the address", () => {
  it("round-trips intent and step", () => {
    const flows = [
      { step: "intent", intent: null, service: null },
      { step: "offers", intent: "mail", service: null },
      { step: "scratch", intent: null, service: null },
      { step: "scratch", intent: "booking", service: null },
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
  it("step 1 is the bare address and step 2 its intent alone", () => {
    expect(flowHref({ step: "intent" })).toBe("/sources/add");
    expect(flowHref({ step: "offers", intent: "mail" })).toBe(
      "/sources/add?intent=mail"
    );
  });
  it("reads an alias as its intake type and drops an unknown one", () => {
    expect(readFlow(q("intent=email.thread"), admin).intent).toBe("mail");
    expect(readFlow(q("intent=bogus"), admin)).toEqual({
      step: "intent",
      intent: null,
      service: null,
    });
  });
  it("falls back to the step before on a missing service or an unknown step", () => {
    expect(readFlow(q("intent=mail&step=service"), admin)).toEqual({
      step: "offers",
      intent: "mail",
      service: null,
    });
    expect(readFlow(q("step=done"), admin).step).toBe("intent");
    expect(readFlow(q("step=bogus&service=x"), admin).step).toBe("intent");
    expect(readFlow(q(""), admin).step).toBe("intent");
  });
  it("a member's own service steps read as written", () => {
    expect(readFlow(q("intent=mail&step=service&service=g"), member)).toEqual({
      step: "service",
      intent: "mail",
      service: "g",
    });
  });
  it("Back goes to the question before", () => {
    expect(backHref(readFlow(q("intent=mail"), admin))).toBe("/sources/add");
    expect(backHref(readFlow(q("intent=mail&step=scratch"), admin))).toBe(
      "/sources/add?intent=mail"
    );
    expect(backHref(readFlow(q("step=scratch"), admin))).toBe("/sources/add");
    expect(backHref(readFlow(q("intent=mail&step=webhook"), admin))).toBe(
      "/sources/add?intent=mail&step=scratch"
    );
    expect(
      backHref(readFlow(q("intent=mail&step=service&service=g"), admin))
    ).toBe("/sources/add?intent=mail");
  });
  it("numbers the steps of each path", () => {
    expect(stepPosition("offers", "mail")).toEqual({ n: 2, total: 4 });
    expect(stepPosition("scratch", null)).toEqual({ n: 2, total: 4 });
    expect(stepPosition("scratch", "mail")).toEqual({ n: 3, total: 5 });
    expect(stepPosition("minted", "mail")).toEqual({ n: 5, total: 5 });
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

  it("the vault step needs its intake: without one it is step 1", () => {
    expect(readFlow(q("step=vault&service=resend"), admin).step).toBe("intent");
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
      expect(readFlow(q(`step=${step}`), member).step).toBe("scratch");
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
    ).toEqual({ state: "failed", detail: "Fetch: 404" });
    expect(firstSyncView(read([sub({ status: "error" })]), now)).toEqual({
      state: "failed",
      detail: null,
    });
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
    expect(stepPosition("synced", null)).toEqual({ n: 4, total: 4 });
    expect(stepPosition("synced", "mail")).toEqual({ n: 5, total: 5 });
    expect(backHref(readFlow(q("step=synced&service=cfg-1"), admin))).toBe(
      "/sources"
    );
  });
});
