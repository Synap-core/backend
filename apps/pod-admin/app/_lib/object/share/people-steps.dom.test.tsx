// @vitest-environment jsdom
/**
 * Share › a web page › people, mounted for real (jsdom): the REAL list, steps
 * and hook against a fake tRPC that behaves as the real one: a list read is
 * kept until it is read again, and a failed re-read keeps the last answer
 * beside its error; the acts answer and change the list as
 * `services/sharing/page-share.ts` does. HeroUI's controls are drawn plain.
 * The public link and what goes out are at rest here: they are
 * `open/_views/document-share.dom.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import type { PagePerson } from "./page-people-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  /** The pod's list, and its newest version. */
  people: [] as unknown[],
  latest: "v1" as string | null,
  allowed: true,
  listError: null as string | null,
  asked: [] as unknown[],
  /** What was read last, per page (the query cache). */
  cache: new Map<string, { data: unknown; error: unknown }>(),
  calls: [] as [string, Record<string, unknown>][],
  /** What the next act is refused with. */
  refuse: null as string | null,
  /** The words it is refused with; `refuse: "lost"` = no answer came back. */
  refuseWords: "",
  /** Holds the next act until it is let go. */
  held: null as Promise<void> | null,
  /** How often the button's own read was asked for again. */
  told: 0,
  /** What `sharePage` says about the person. */
  person: {} as Record<string, unknown>,
}));

vi.mock("../../../../lib/trpc", async () => {
  const react = await import("react");
  const mutation =
    (name: string, then: (input: Record<string, unknown>) => unknown) =>
    () => ({
      mutateAsync: async (input: Record<string, unknown>) => {
        h.calls.push([name, input]);
        await h.held;
        if (h.refuse === "lost") throw new Error("Failed to fetch");
        if (h.refuse)
          throw { message: h.refuseWords, data: { code: h.refuse } };
        return then(input);
      },
    });
  const answer = () => ({
    latestVersion: h.latest && { id: h.latest, number: 1 },
    allowed: h.allowed,
    people: h.people,
    truncated: false,
  });
  return {
    trpc: {
      useUtils: () => ({
        shares: {
          sharedNow: { invalidate: async () => void (h.told += 1) },
        },
      }),
      shares: {
        listPageShares: {
          useQuery: (
            input: { documentId: string },
            { enabled }: { enabled: boolean }
          ) => {
            const [, redraw] = react.useState(0);
            const { documentId } = input;
            const refetch = async () => {
              h.asked.push(input);
              const next = h.listError
                ? {
                    data: h.cache.get(documentId)?.data,
                    error: { data: { code: h.listError } },
                  }
                : { data: answer(), error: null };
              h.cache.set(documentId, next);
              redraw((n) => n + 1);
              return next;
            };
            react.useEffect(() => {
              if (enabled && !h.cache.has(documentId)) void refetch();
            }, [enabled, documentId]);
            const last = h.cache.get(documentId);
            return { data: last?.data, error: last?.error ?? null, refetch };
          },
        },
        sharePage: {
          useMutation: mutation("sharePage", (input) => {
            const people = h.people as PagePerson[];
            const expiresAt = input.expiresAt as Date | null;
            const joined = h.person.status === "joined";
            h.people = people.some((p) => p.email === input.email)
              ? people.map((p) =>
                  p.email === input.email ? { ...p, expiresAt } : p
                )
              : [
                  {
                    shareId: `new-${input.email}`,
                    email: input.email,
                    name: null,
                    status: joined ? "joined" : "invited",
                    behind: false,
                    expiresAt,
                  },
                  ...people,
                ];
            return {
              status: "created",
              shareId: `new-${input.email}`,
              email: input.email,
              expiresAt,
              person: h.person,
            };
          }),
        },
        updatePage: {
          // Who joined reads it at once; an open invitation stays as it is; a
          // dead one is replaced, its token given this once.
          useMutation: mutation("updatePage", ({ shareId }) => {
            const people = h.people as PagePerson[];
            const p = people.find((x) => x.shareId === shareId)!;
            const fresh = p.status === "invite_expired";
            h.people = people.map((x) =>
              x === p
                ? { ...x, behind: false, status: fresh ? "invited" : x.status }
                : x
            );
            return {
              status: "updated",
              shareId,
              email: p.email,
              expiresAt: p.expiresAt,
              person: {
                status: fresh
                  ? "invited"
                  : p.status === "joined"
                    ? "joined"
                    : "already_invited",
                emailSent: false,
                expiresAt: new Date(2099, 0, 8),
                ...(fresh ? { token: "fresh" } : {}),
              },
            };
          }),
        },
        unsharePage: {
          useMutation: mutation("unsharePage", (input) => {
            h.people = (h.people as PagePerson[]).filter(
              (p) => p.shareId !== input.shareId
            );
            return {};
          }),
        },
      },
    },
  };
});

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  type P = Record<string, unknown> & { children?: ReactNode };
  const Button = (p: P) => (
    <button
      type={p.type === "submit" ? "submit" : "button"}
      aria-label={p["aria-label"] as string}
      data-color={p.color as string}
      data-share-row={p["data-share-row"] as string}
      disabled={((p.isDisabled || p.isLoading) as boolean) || undefined}
      onClick={() => (p.onPress as (() => void) | undefined)?.()}
    >
      {p.children}
    </button>
  );
  const Input = (p: P) => (
    <>
      <input
        type={(p.type as string) ?? "text"}
        readOnly={p.isReadOnly as boolean}
        aria-label={(p["aria-label"] ?? p.label) as string}
        value={p.value as string}
        onChange={(e) =>
          (p.onValueChange as (v: string) => void)(e.target.value)
        }
      />
      <span>{(p.errorMessage ?? p.description) as string}</span>
    </>
  );
  const Checkbox = (p: P) => (
    <label>
      <input
        type="checkbox"
        aria-label="No end date"
        checked={p.isSelected as boolean}
        onChange={(e) =>
          (p.onValueChange as (v: boolean) => void)(e.target.checked)
        }
      />
      {p.children}
    </label>
  );
  return {
    ...real,
    Button,
    Checkbox,
    Input,
  };
});

import { PageShareSteps } from "./page-share-steps";
import type { PageSending } from "./page-sending";
import type { PublicCopy } from "./public-section";
import { usePagePeople } from "./use-page-people";

/** What goes out is known, and is the page as it is. */
const SENDING = {
  read: {
    state: "read",
    data: { partOf: null, reads: [], versions: null, pageFingerprint: null },
    limits: [],
    runsScripts: false,
  },
  saving: null,
} as unknown as PageSending;
const NO_LINK = {
  view: { kind: "off", canTurnOff: false },
  pending: null,
  failure: null,
  onLeave() {},
} as unknown as PublicCopy;

const said: string[] = [];
function Harness({ documentId = "page-1", enabled = true }) {
  const people = usePagePeople(documentId, (w) => said.push(w), { enabled });
  return (
    <>
      <button onClick={people.onOpen}>open</button>
      <PageShareSteps
        key={documentId}
        sending={SENDING}
        people={people}
        publicCopy={NO_LINK}
        download={{
          state: {
            items: [],
            unavailable: null,
            pdfRoute: "pod",
            running: false,
          },
          receipt: null,
          onOpen() {},
          onAction() {},
          makePdf() {},
        }}
        made={false}
        paper={undefined}
        spaceName="Operations"
        link="https://pod.test/open/document/page-1"
        linkFailed={false}
        onLinkCopied={() => {}}
        seenPdf={null}
      />
    </>
  );
}

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? "";
const step = () =>
  host.querySelector("[data-share-step]")!.getAttribute("data-share-step");
const named = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name
  );
const click = (name: string) => {
  const button = named(name);
  expect(button, name).toBeTruthy();
  return act(async () => button!.click());
};
/** A row of the list, by whose it is. */
const rowOf = (shareId: string) =>
  host.querySelector<HTMLButtonElement>(`[data-share-row="${shareId}"]`);
const openRow = (shareId: string) => {
  expect(rowOf(shareId), shareId).toBeTruthy();
  return act(async () => rowOf(shareId)!.click());
};
const typeIn = (label: string, value: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`
    )!;
    expect(input, label).toBeTruthy();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const typeEmail = (value: string) => typeIn("Email address", value);
const typeUntil = async (value: string) => {
  if (named("Add an end date")) await click("Add an end date");
  await typeIn("Access ends on", value);
};
/** From the list: the address typed, and sent. */
const invite = async (email: string) => {
  await openRow("invite");
  await typeEmail(email);
  await click("Send invitation");
};
/** `YYYY-MM-DD`, some days from today, in local time as the field gives it. */
const dayFrom = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
};
const clipboard = () => {
  const copied: string[] = [];
  vi.stubGlobal("navigator", {
    clipboard: { writeText: async (s: string) => void copied.push(s) },
  });
  return copied;
};
const mount = async (
  props: { documentId?: string; enabled?: boolean } = {}
) => {
  await act(async () => root.render(<Harness {...props} />));
};
const opened = async () => {
  await mount();
  await click("open");
};
const person = (over: Partial<PagePerson> = {}): PagePerson => ({
  shareId: "s1",
  email: "ana@x.io",
  name: "Ana",
  status: "joined",
  inviteId: null,
  versionId: "v1",
  versionNumber: 1,
  behind: false,
  sharedAt: null,
  expiresAt: null,
  ...over,
});
const alert = () => host.querySelector("[role=alert]")?.textContent;

beforeEach(() => {
  setAmbientCatalogLocale("en");
  Object.assign(h, {
    people: [],
    latest: "v1",
    allowed: true,
    listError: null,
    asked: [],
    calls: [],
    refuse: null,
    refuseWords: "",
    held: null,
    told: 0,
    cache: new Map(),
    person: {
      status: "invited",
      emailSent: false,
      token: "tok/1",
      expiresAt: new Date(2099, 0, 8),
    },
  });
  said.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("inviting one person", () => {
  it.each([
    [
      "no_mailer",
      "Email can’t be sent from here",
      /No email was sent|may still/,
    ],
    ["no_answer", "The email may still arrive", /No email was sent|can’t send/],
    ["not_sent", "No email was sent", /can’t send|may still/],
  ])(
    "%s: says what is known of the email, on their step, with the link to copy",
    async (emailIssue, words, never) => {
      const copied = clipboard();
      h.person = { ...(h.person as object), emailIssue };
      await opened();
      await invite("ana@x.io");
      expect(step()).toBe("person");
      expect(text()).toContain(words);
      expect(text()).not.toMatch(never);
      expect(said.at(-1)).toContain(words);
      // It is the next move: the one filled button.
      expect(
        [...host.querySelectorAll("[data-color=primary]")].map(
          (b) => b.textContent
        )
      ).toEqual(["Copy their link"]);
      await click("Copy their link");
      expect(copied).toEqual([`${window.location.origin}/invite/tok%2F1`]);
    }
  );

  it("an email that went: back on the list, which says so; the link waits on their step", async () => {
    const copied = clipboard();
    h.person = {
      status: "invited",
      emailSent: true,
      emailIssue: null,
      token: "tok/1",
    };
    await opened();
    await invite("ana@x.io");
    expect(step()).toBe("home");
    expect(text()).toContain("Invitation sent to ana@x.io.");
    expect(rowOf("new-ana@x.io")?.textContent).toContain("Invited");
    await openRow("new-ana@x.io");
    await click("Copy their link");
    expect(copied).toEqual([`${window.location.origin}/invite/tok%2F1`]);
    // The list does not say it for ever.
    await click("Back");
    expect(text()).not.toContain("Invitation sent");
  });

  it("sends the page's NEWEST version, and has the button's mark asked again", async () => {
    await opened();
    // The page was made again since the list was read.
    h.latest = "v2";
    await openRow("invite");
    await typeEmail(" ana@x.io ");
    await click("Send invitation");
    expect(h.calls).toEqual([
      [
        "sharePage",
        {
          documentId: "page-1",
          versionId: "v2",
          email: "ana@x.io",
          expiresAt: null,
        },
      ],
    ]);
    expect(h.told).toBe(1);
  });

  it("the link says until when it works: their end date, when that is sooner", async () => {
    await opened();
    await invite("ana@x.io");
    expect(text()).toMatch(/It works until .*2099/);
    await click("Back");
    await openRow("invite");
    await typeEmail("bo@x.io");
    await typeUntil(dayFrom(400));
    await click("Send invitation");
    expect(host.querySelector("[data-share-standing]")?.textContent).toContain(
      dayFrom(400).slice(0, 4)
    );
  });

  it("a second invitation never costs the first its link", async () => {
    const copied = clipboard();
    await opened();
    await invite("ana@x.io");
    h.person = { ...h.person, token: "tok2" };
    await click("Back");
    await invite("bo@x.io");
    await click("Back");
    await openRow("new-ana@x.io");
    await click("Copy their link");
    expect(copied).toEqual([`${window.location.origin}/invite/tok%2F1`]);
  });

  it("the clipboard refuses: said in view, with the link there to select", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async () => {
          throw new Error("refused");
        },
      },
    });
    await opened();
    await invite("ana@x.io");
    await click("Copy their link");
    expect(alert()).toContain("Couldn’t copy the invite link");
    const field = host.querySelector<HTMLInputElement>(
      'input[aria-label="Invite link for ana@x.io"]'
    );
    expect(field?.value).toBe(`${window.location.origin}/invite/tok%2F1`);
    expect(said.at(-1)).toContain("Couldn’t copy the invite link");
  });

  it("a list that cannot be read after: said, and the link is there once it can", async () => {
    await opened();
    await openRow("invite");
    await typeEmail("ana@x.io");
    let letGo = () => {};
    h.held = new Promise((done) => (letGo = done));
    await click("Send invitation");
    h.listError = "INTERNAL_SERVER_ERROR";
    await act(async () => letGo());
    expect(text()).toContain("Couldn’t check who this page is shared with");
    // What became of the invitation is not lost with the list.
    expect(text()).toContain("No email was sent");
    h.listError = null;
    await click("Try again");
    // Straight to their step, where the link to send by hand is.
    expect(step()).toBe("person");
    expect(named("Copy their link")).toBeTruthy();
  });

  it("two presses in one frame invite once", async () => {
    await opened();
    await openRow("invite");
    await typeEmail("ana@x.io");
    const send = named("Send invitation")!;
    await act(async () => {
      send.click();
      send.click();
    });
    expect(h.calls).toHaveLength(1);
  });

  it("the version cannot be read: nothing is sent from the last one seen", async () => {
    await opened();
    await openRow("invite");
    await typeEmail("ana@x.io");
    h.listError = "INTERNAL_SERVER_ERROR";
    await click("Send invitation");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("so nothing was sent");
  });

  it("another page starts with an empty form, and an act still running does not touch it", async () => {
    await opened();
    await openRow("invite");
    await typeEmail("ana@x.io");
    let letGo = () => {};
    h.held = new Promise((done) => (letGo = done));
    await click("Send invitation");
    await mount({ documentId: "page-2" });
    await openRow("invite");
    expect(host.querySelector("input")!.value).toBe("");
    await typeEmail("cy@x.io");
    await act(async () => letGo());
    expect(host.querySelector("input")!.value).toBe("cy@x.io");
    expect(step()).toBe("invite");
    // Its link is kept, with its own page.
    await mount({ documentId: "page-1" });
    await openRow("new-ana@x.io");
    expect(named("Copy their link")).toBeTruthy();
  });

  it("already invited: says why there is no link, and how to get one", async () => {
    h.person = { status: "already_invited", emailSent: false };
    await opened();
    await invite("ana@x.io");
    expect(text()).toContain("already has an open invitation");
    await openRow("new-ana@x.io");
    expect(named("Copy their link")).toBeUndefined();
    expect(text()).toContain("invitation link can’t be shown again");
  });

  it("cannot be sent before there is an address", async () => {
    await opened();
    await openRow("invite");
    expect(named("Send invitation")!.disabled).toBe(true);
    await typeEmail("ana");
    expect(named("Send invitation")!.disabled).toBe(true);
    await typeEmail("ana@x.io");
    expect(named("Send invitation")!.disabled).toBe(false);
  });

  it("a page with no saved version is never sent as nothing", async () => {
    h.latest = null;
    await opened();
    await invite("ana@x.io");
    expect(h.calls).toEqual([]);
    expect(alert()).toContain("no saved version");
  });

  it("asks for an address alone; the date only when it is wanted", async () => {
    await opened();
    await openRow("invite");
    expect(host.querySelectorAll("input")).toHaveLength(1);
    await click("Add an end date");
    expect(host.querySelectorAll("input")).toHaveLength(2);
  });

  it("an end date is sent as the end of that day; a past one is refused in words", async () => {
    await opened();
    await openRow("invite");
    await typeEmail("ana@x.io");
    await typeUntil(dayFrom(-1));
    await click("Send invitation");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Choose today or a later day.");
    await typeUntil(dayFrom(7));
    expect(text()).not.toContain("Choose today or a later day.");
    await click("Send invitation");
    const sent = h.calls[0]![1].expiresAt as Date;
    const week = new Date();
    week.setDate(week.getDate() + 7);
    week.setHours(23, 59, 59, 999);
    expect(sent.getTime()).toBe(week.getTime());
  });

  it("inviting somebody again with no date keeps the one they have, and says so", async () => {
    const held = new Date(2099, 5, 1);
    h.people = [person({ expiresAt: held })];
    await opened();
    await openRow("invite");
    await typeEmail("ana@x.io");
    expect(text()).toMatch(/They keep the end date they have, .*2099/);
    await click("Send invitation");
    expect(h.calls[0]![1].expiresAt).toEqual(held);
  });

  it("their end date can be taken off, only when asked", async () => {
    h.people = [person({ expiresAt: new Date(2099, 5, 1) })];
    await opened();
    await openRow("invite");
    await typeEmail("bo@x.io");
    expect(host.querySelector("input[type=checkbox]")).toBeNull();
    await typeEmail("ana@x.io");
    await act(async () =>
      host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click()
    );
    expect(text()).not.toContain("They keep the end date");
    await click("Send invitation");
    expect(h.calls[0]![1].expiresAt).toBeNull();
  });

  it("a half-typed date is asked for, never read as no end date", async () => {
    await opened();
    await openRow("invite");
    await typeEmail("ana@x.io");
    await click("Add an end date");
    // What a browser reports: an empty value, and bad input.
    Object.defineProperty(host.querySelector("input[type=date]")!, "validity", {
      value: { badInput: true },
    });
    await click("Send invitation");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Finish the date, or clear it.");
  });

  it("a refusal says why; no answer never says nothing happened", async () => {
    await opened();
    h.refuse = "lost";
    await invite("ana@x.io");
    expect(alert()).toContain("No confirmation came back");
    // The address is kept to try again.
    expect(host.querySelector("input")!.value).toBe("ana@x.io");
    h.refuse = "CONFLICT";
    await click("Send invitation");
    expect(alert()).toContain("This just changed");
    h.refuse = "FORBIDDEN";
    h.refuseWords = "Only the page's owner can share it.";
    await click("Send invitation");
    expect(alert()).toContain("Only the page’s owner or an admin");
    h.refuse = "BAD_REQUEST";
    h.refuseWords = "This version has nothing to show. Send another one.";
    await click("Send invitation");
    expect(alert()).toContain("can’t be opened");
    // Said on the step it happened on, and nowhere else.
    await click("Back");
    expect(alert()).toBeUndefined();
  });
});

describe("one person who has the page", () => {
  it("with an older version: marked on the list, sent the new one only when asked", async () => {
    h.people = [
      person({ behind: true }),
      person({ shareId: "s2", name: "Bo" }),
    ];
    h.latest = "v3";
    await opened();
    expect(rowOf("s1")!.textContent).toContain("Has an older version");
    expect(rowOf("s2")!.textContent).toContain("Can open it");
    await openRow("s1");
    expect(text()).toContain("as it was before your changes");
    expect(h.calls).toEqual([]);
    await click("Send new");
    expect(h.calls).toEqual([
      ["updatePage", { shareId: "s1", versionId: "v3" }],
    ]);
    expect(text()).toContain("ana@x.io can open the new version now.");
    expect(named("Send new")).toBeUndefined();
    // The button pressed is gone: the step's name has the focus.
    expect(document.activeElement?.textContent).toBe("Ana");
  });

  it("who has the newest is offered nothing to send", async () => {
    h.people = [person()];
    await opened();
    await openRow("s1");
    expect(text()).toContain("Sees the newest version of this page.");
    expect(named("Send new")).toBeUndefined();
  });

  it("their link is the page's own address, which only they open", async () => {
    const copied = clipboard();
    h.people = [person()];
    await opened();
    await openRow("s1");
    await click("Copy their link");
    expect(copied).toEqual([`${window.location.origin}/shared/s1`]);
  });

  it("sent to somebody who has not joined: never said to be open to them", async () => {
    h.people = [person({ status: "invited", behind: true })];
    await opened();
    await openRow("s1");
    await click("Send new");
    expect(text()).toContain("hasn’t joined yet");
    expect(text()).not.toContain("can open the new version now");
    expect(said.at(-1)).toContain("hasn’t joined yet");
  });

  it("whose invitation ran out: invited again from there, with the new link", async () => {
    const copied = clipboard();
    h.people = [person({ status: "invite_expired" })];
    await opened();
    expect(rowOf("s1")!.textContent).toContain("Invitation expired");
    await openRow("s1");
    await click("Invite again");
    expect(text()).toContain("their invitation had expired");
    await click("Copy their link");
    expect(copied).toEqual([`${window.location.origin}/invite/fresh`]);
  });

  it("whose access ended: invited again, their address filled in", async () => {
    h.people = [person({ status: "expired", expiresAt: new Date(2020, 0, 1) })];
    await opened();
    await openRow("s1");
    expect(text()).toContain("Their access has ended.");
    await click("Invite again");
    expect(step()).toBe("invite");
    expect(host.querySelector("input")!.value).toBe("ana@x.io");
  });

  it("opened again: the list is read again", async () => {
    await opened();
    expect(host.querySelector("[data-shared-list]")).toBeNull();
    h.people = [person()];
    await click("open");
    expect(rowOf("s1")!.textContent).toContain("Can open it");
  });

  it("each says until when, and one whose date is over says it ended", async () => {
    h.people = [
      person({ expiresAt: new Date(2099, 2, 4, 23, 59) }),
      person({ shareId: "s2", name: "Bo" }),
      person({
        shareId: "s3",
        name: "Cy",
        status: "expired",
        expiresAt: new Date(2020, 0, 1),
      }),
    ];
    await opened();
    expect(rowOf("s1")!.textContent).toMatch(/Can open it · until .*2099/);
    expect(rowOf("s2")!.textContent).not.toContain("until");
    expect(rowOf("s3")!.textContent).toContain("Access ended");
    expect(rowOf("s3")!.textContent).not.toContain("until");
  });

  it("Stop is a step that says what it does; Back keeps them; the press is one", async () => {
    h.people = [person()];
    await opened();
    await openRow("s1");
    await click("Stop sharing");
    expect(step()).toBe("stopPerson");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Stop sharing with Ana?");
    expect(text()).toContain("Ana can no longer open this page.");
    await click("Back");
    expect(step()).toBe("person");
    await click("Stop sharing");
    await click("Stop sharing");
    expect(h.calls).toEqual([["unsharePage", { shareId: "s1" }]]);
    expect(step()).toBe("home");
    expect(rowOf("s1")).toBeNull();
    expect(said.at(-1)).toContain("can’t be taken back");
    expect(h.told).toBe(1);
  });

  it("stopping one person takes their link away, never another's", async () => {
    await opened();
    await invite("ana@x.io");
    h.person = { ...h.person, token: "tok2" };
    await click("Back");
    await invite("bo@x.io");
    await click("Stop sharing");
    await click("Stop sharing");
    expect(h.calls.at(-1)).toEqual(["unsharePage", { shareId: "new-bo@x.io" }]);
    await openRow("new-ana@x.io");
    expect(named("Copy their link")).toBeTruthy();
  });

  it("gone meanwhile, stopped by somebody else: back on the list", async () => {
    h.people = [person()];
    await opened();
    await openRow("s1");
    h.people = [];
    await click("open");
    expect(step()).toBe("home");
  });

  it("many people: a few, then all of them, so each can be stopped", async () => {
    h.people = Array.from({ length: 6 }, (_, i) =>
      person({ shareId: `s${i}`, email: `p${i}@x.io`, name: `P${i}` })
    );
    await opened();
    expect(rowOf("s3")).toBeTruthy();
    expect(rowOf("s4")).toBeNull();
    await click("Show all 6");
    expect(rowOf("s5")).toBeTruthy();
  });
});

describe("what the pod will not do here", () => {
  it("asks nothing until Share opens, nor for a document that is not a made page", async () => {
    await mount();
    expect(h.asked).toEqual([]);
    await mount({ enabled: false });
    await click("open");
    expect(h.asked).toEqual([]);
  });

  it("someone who may not share it: who can, and no way in", async () => {
    h.listError = "FORBIDDEN";
    await opened();
    expect(text()).toContain("Only the page’s owner or an admin");
    expect(rowOf("invite")).toBeNull();
  });

  it("a space that shares with nobody outside: nobody new, and who has it can still be stopped", async () => {
    h.allowed = false;
    h.people = [person({ behind: true })];
    await opened();
    expect(rowOf("invite")).toBeNull();
    expect(text()).toContain("doesn’t allow sharing");
    // The pod refuses their every open: the row never says they can.
    expect(rowOf("s1")!.textContent).toContain("Can’t open it");
    await openRow("s1");
    expect(named("Send new")).toBeUndefined();
    expect(named("Copy their link")).toBeUndefined();
    expect(named("Stop sharing")).toBeTruthy();
  });

  it("a failed read is said with Try again, and nothing is offered on it", async () => {
    h.listError = "INTERNAL_SERVER_ERROR";
    await opened();
    expect(text()).toContain("Couldn’t check who this page is shared with");
    expect(rowOf("invite")).toBeNull();
    h.listError = null;
    await click("Try again");
    expect(rowOf("invite")).toBeTruthy();
  });
});
