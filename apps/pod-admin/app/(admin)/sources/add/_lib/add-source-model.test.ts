import { describe, expect, it } from "vitest";
import {
  createRefusalOf,
  doneHref,
  flowHref,
  onlySpace,
  pickTarget,
  readFlow,
  groupServices,
  intakesOf,
  OTHER_GROUP,
  serviceEntries,
  showWebhookRow,
  webhookFormReady,
  type ServiceRowInput,
} from "./add-source-model";

const NAMES = { mail: "Mail", event: "Events", contact: "Contacts" };
const row = (
  o: Partial<ServiceRowInput> & { id: string }
): ServiceRowInput => ({
  sourceName: o.id,
  connected: false,
  ...o,
});

const rows: ServiceRowInput[] = [
  row({ id: "zeta-mail", syncKinds: [{ kind: "mail" }] }),
  row({
    id: "gmail",
    connected: true,
    connectionId: "c1",
    syncKinds: [{ kind: "email.thread" }, { kind: "event" }],
  }),
  row({ id: "alpha-mail", syncKinds: [{ kind: "email.thread" }] }),
  row({ id: "cal", syncKinds: [{ kind: "event" }, { kind: "contact" }] }),
  row({ id: "mystery" }),
  row({ id: "gmail", sourceName: "duplicate" }),
];

describe("add a source: step 1 rows", () => {
  it("resolves aliases and orders what comes in by the closed list", () => {
    expect(intakesOf([{ kind: "email.thread" }, { kind: "event" }])).toEqual([
      "event",
      "mail",
    ]);
    expect(intakesOf(undefined)).toEqual([]);
  });

  it("groups by first intake type, unknown last, one entry per id", () => {
    const g = groupServices(serviceEntries(rows), "", NAMES);
    expect(g.map((x) => x.key)).toEqual(["event", "mail", OTHER_GROUP]);
    expect(
      g.flatMap((x) => x.entries).filter((e) => e.id === "gmail")
    ).toHaveLength(1);
  });

  it("lists not-connected first inside a group, then by name", () => {
    const mail = groupServices(serviceEntries(rows), "", NAMES).find(
      (x) => x.key === "mail"
    );
    expect(mail?.entries.map((e) => e.id)).toEqual(["alpha-mail", "zeta-mail"]);
    const event = groupServices(serviceEntries(rows), "", NAMES).find(
      (x) => x.key === "event"
    );
    expect(event?.entries.map((e) => e.id)).toEqual(["cal", "gmail"]);
  });

  it("searches by service name or by what comes in", () => {
    const e = serviceEntries(rows);
    expect(
      groupServices(e, "contacts", NAMES).flatMap((x) =>
        x.entries.map((y) => y.id)
      )
    ).toEqual(["cal"]);
    expect(
      groupServices(e, "MYST", NAMES).flatMap((x) => x.entries.map((y) => y.id))
    ).toEqual(["mystery"]);
    expect(groupServices(e, "zzz", NAMES)).toEqual([]);
  });

  it("marks a connection waiting on an approval", () => {
    const [e] = serviceEntries([
      row({ id: "x", pendingInstall: { proposalIds: ["p"] } }),
    ]);
    expect(e?.state).toBe("pending_install");
  });
});

describe("who sees the webhook row", () => {
  it("never a member, whatever they type", () => {
    expect(showWebhookRow(false, "", "Any service that sends webhooks")).toBe(
      false
    );
    expect(
      showWebhookRow(false, "webhook", "Any service that sends webhooks")
    ).toBe(false);
  });
  it("an admin, unless the search does not match", () => {
    expect(showWebhookRow(true, "", "Any service that sends webhooks")).toBe(
      true
    );
    expect(
      showWebhookRow(true, "WEBHOOK", "Any service that sends webhooks")
    ).toBe(true);
    expect(
      showWebhookRow(true, "gmail", "Any service that sends webhooks")
    ).toBe(false);
  });
});

describe("done and the webhook form", () => {
  it("opens the connection, else the list", () => {
    expect(doneHref({ kind: "service", connectionId: "a b" })).toBe(
      "/sources/a%20b"
    );
    expect(doneHref({ kind: "service", connectionId: null })).toBe("/sources");
    expect(doneHref({ kind: "webhook", sourceId: null })).toBe("/sources");
  });
  it("needs a name and a space", () => {
    expect(webhookFormReady("  ", "w")).toBe(false);
    expect(webhookFormReady("GitHub", "")).toBe(false);
    expect(webhookFormReady("GitHub", "w")).toBe(true);
  });
});

describe("the flow in the address", () => {
  const q = (s: string) => new URLSearchParams(s);
  const admin = { isPodAdmin: true };
  it("reads the step and its service", () => {
    expect(readFlow(q("step=service&service=google"), admin)).toEqual({
      step: "service",
      service: "google",
    });
    expect(readFlow(q("step=webhook"), admin)).toEqual({
      step: "webhook",
      service: null,
    });
  });
  it("never opens the webhook step for a member (a pod admin's door)", () => {
    const member = { isPodAdmin: false };
    expect(readFlow(q("step=webhook"), member)).toEqual({
      step: "pick",
      service: null,
    });
    // A member's own service steps still read as written.
    expect(readFlow(q("step=service&service=google"), member)).toEqual({
      step: "service",
      service: "google",
    });
  });
  it("falls back to step 1 on a missing service or an unknown step", () => {
    expect(readFlow(q("step=service"), admin)).toEqual({
      step: "pick",
      service: null,
    });
    expect(readFlow(q("step=done"), admin)).toEqual({
      step: "pick",
      service: null,
    });
    expect(readFlow(q("step=bogus&service=x"), admin)).toEqual({
      step: "pick",
      service: null,
    });
    expect(readFlow(q(""), admin)).toEqual({ step: "pick", service: null });
  });
  it("writes what it reads", () => {
    expect(flowHref({ step: "pick" })).toBe("/sources/add");
    expect(flowHref({ step: "service", service: "google" })).toBe(
      "/sources/add?step=service&service=google"
    );
    expect(
      readFlow(
        q(flowHref({ step: "done", service: "a" }).split("?")[1]!),
        admin
      )
    ).toEqual({
      step: "done",
      service: "a",
    });
  });
  it("a connected service opens its connection, never a fake step", () => {
    expect(
      pickTarget({ id: "g", state: "connected", connectionId: "c 1" })
    ).toEqual({ kind: "open", href: "/sources/c%201" });
    expect(
      pickTarget({ id: "g", state: "available", connectionId: null }).kind
    ).toBe("connect");
  });
});

describe("a webhook's landing and refusals", () => {
  it("lands on the new source's page", () => {
    expect(doneHref({ kind: "webhook", sourceId: "s-1" })).toBe("/sources/s-1");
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
