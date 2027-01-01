// @vitest-environment jsdom
/**
 * What the consent page draws while nothing is asked of the person, MOUNTED:
 * the real `ConsentForm` over a stood-in context read and decision. The rule
 * of what is silent is the server's (`podConsentDecision`), not tested here.
 *
 * The apps are made up, and the unapproved one claims a name and a picture:
 * the waiting screen must show neither.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  catalogProblems,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";

interface Read {
  data: unknown;
  error: unknown;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
}
const NOTHING: Read = {
  data: undefined,
  error: null,
  isLoading: false,
  isFetching: false,
  isError: false,
};
interface Callbacks {
  onSuccess: (r: { redirectTo: string }) => void;
  onError: (err: unknown) => void;
}
const h = vi.hoisted(() => ({
  read: {} as unknown,
  refetch: (async () => ({})) as () => Promise<unknown>,
  refetched: 0,
  sent: [] as { input: Record<string, unknown>; cb: unknown }[],
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    users: { me: { useQuery: () => ({ data: undefined }) } },
    workspaces: {
      ensureTemplate: {
        useMutation: () => ({ mutate: () => {}, isPending: false }),
      },
    },
    apiKeys: {
      getOAuthConsentContext: {
        useQuery: () => ({
          ...(h.read as object),
          refetch: () => {
            h.refetched += 1;
            return h.refetch();
          },
        }),
      },
    },
  },
}));
vi.mock("../../_lib/presence/use-request-doors", () => ({
  useDecideOAuthAuthorization: () => ({
    mutate: (input: Record<string, unknown>, cb: unknown) =>
      void h.sent.push({ input, cb }),
  }),
}));

import { ReaderLocaleScope } from "../../../lib/i18n/locale-provider";
import {
  APPEARS_AFTER_MS,
  GIVE_UP_AFTER_MS,
  SLOW_AFTER_MS,
} from "../../_lib/app-opening/app-opening";
import * as openingCopy from "../../_lib/app-opening/copy";
import { ConsentForm } from "./ConsentForm";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const CLIENT = "https://atelier.example/.well-known/synap-client.json";
const ICON = "data:image/png;base64,iVBORw0KGgo=";
const NAME = "Atelier Quill";

/** The context the pod answers for the made-up app. */
function contextOf(podConsent: unknown): unknown {
  return {
    clientId: CLIENT,
    clientKind: "cimd",
    clientName: NAME,
    redirectUri: "https://atelier.example/cb",
    redirectHost: "atelier.example",
    scopes: ["entity.note.read"],
    registeredAt: new Date("2026-12-01T00:00:00Z"),
    appSignIn: null,
    reauthenticate: false,
    reconfirmDevice: false,
    podCredentialRequired: false,
    podConsent,
    app: {
      domain: "atelier.example",
      verified: false,
      actsAs: { kind: "agent", note: "It acts as its own agent." },
      homepage: null,
      permissions: [
        {
          permission: "entity.note.read",
          workspaces: [
            { workspaceId: "w1", workspaceName: "Studio", templateSlug: null },
          ],
          reason: null,
        },
      ],
      podWide: [],
      podWideKinds: [],
      approved: [],
      templates: [],
      ignoredScopes: [],
      ask: null,
    },
  };
}
const SILENT = {
  decision: "silent",
  reason: null,
  source: "pod",
  icon: ICON,
};
const read = (podConsent: unknown): Read => ({
  ...NOTHING,
  data: contextOf(podConsent),
});
const LOADING: Read = { ...NOTHING, isLoading: true, isFetching: true };
const UNANSWERED: Read = {
  ...NOTHING,
  isError: true,
  error: new Error("Failed to fetch"),
};

let root: Root | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  h.read = LOADING;
  h.refetch = async () => h.read;
  h.refetched = 0;
  h.sent = [];
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
  setAmbientCatalogLocale("en");
});

const PARAMS = { clientId: CLIENT, redirectUri: "https://atelier.example/cb" };

async function draw(next: Read, locale: "en" | "fr" = "en") {
  h.read = next;
  if (!root) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(
      <ReaderLocaleScope readerLocale={locale}>
        {/* A new object each time, so the page reads the context again. */}
        <ConsentForm params={{ ...PARAMS }} podHost="pod.example" />
      </ReaderLocaleScope>
    );
  });
}
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** The pod refuses, or does not answer, the last decision sent. */
const fail = (err: unknown) =>
  act(async () => {
    (h.sent.at(-1)!.cb as Callbacks).onError(err);
  });
const $ = (sel: string) => document.querySelector<HTMLElement>(sel);
const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  );
const press = (label: string) => act(async () => button(label)!.click());

describe("before the pod has answered", () => {
  it("draws nothing at first, then a neutral line: no form, no app name", async () => {
    await draw(LOADING);
    expect(text()).toBe("");
    await wait(APPEARS_AFTER_MS - 1);
    expect(text()).toBe("");
    await wait(1);
    expect($("[role=status]")!.textContent).toBe("One moment…");
    expect(document.querySelectorAll("button, img, input")).toHaveLength(0);
    expect(document.body.innerHTML).not.toMatch(/atelier/i);
    expect(h.sent).toEqual([]);
  });

  it("the read fails: it says so, and Try again reads again", async () => {
    await draw(UNANSWERED);
    expect($("[role=status]")!.textContent).toContain("The page didn’t open");
    expect(text()).toContain("Your account didn’t answer.");
    expect(document.body.innerHTML).not.toMatch(/atelier/i);
    await press("Try again");
    expect(h.refetched).toBe(1);
  });

  it("a failed read keeps the way to decline", async () => {
    await draw(UNANSWERED);
    await press("Decline and go back");
    expect(h.sent.at(-1)!.input).toMatchObject({ approve: false });
  });
});

describe("an app that is approved or remembered", () => {
  it.each(["pod", "remembered"])(
    "%s: its picture and one sentence, allowed at once, nothing asked",
    async (source) => {
      await draw(read({ ...SILENT, source }));
      await wait(APPEARS_AFTER_MS);
      expect($("[role=status]")!.textContent).toBe(`Opening ${NAME}`);
      const img = $("img")!;
      expect(img.getAttribute("src")).toBe(ICON);
      expect(document.querySelectorAll("button")).toHaveLength(0);
      expect(h.sent.map((s) => s.input)).toEqual([
        { ...PARAMS, approve: true, podApproved: true },
      ]);
    }
  );

  it("speaks French", async () => {
    await draw(read(SILENT), "fr");
    await wait(SLOW_AFTER_MS);
    expect(text()).toContain(`On ouvre ${NAME}`);
    expect(text()).toContain("Encore un instant.");
    expect(catalogProblems({ en: openingCopy.en, fr: openingCopy.fr })).toEqual(
      []
    );
  });

  it("no picture, or one that does not load: its initials", async () => {
    await draw(read({ ...SILENT, icon: undefined }));
    await wait(APPEARS_AFTER_MS);
    expect($("img")).toBeNull();
    // An address is never loaded, whoever sent it.
    await draw(read({ ...SILENT, icon: "https://atelier.example/icon.png" }));
    expect($("img")).toBeNull();
    const initials = $("[data-app-mark=initials]")!.textContent;
    expect(initials).toMatch(/^A/);

    await draw(read(SILENT));
    await act(async () => {
      $("img")!.dispatchEvent(new Event("error"));
    });
    expect($("img")).toBeNull();
    expect($("[data-app-mark=initials]")!.textContent).toBe(initials);
  });

  it("keeps one screen from not known to approved: same element, no second wait", async () => {
    await draw(LOADING);
    await wait(APPEARS_AFTER_MS);
    const heading = $("h1")!;
    expect(heading.textContent).toBe("One moment…");
    await draw(read(SILENT));
    expect($("h1")).toBe(heading);
    expect(heading.textContent).toBe(`Opening ${NAME}`);
  });

  it("says one more thing when it is long", async () => {
    await draw(read(SILENT));
    await wait(SLOW_AFTER_MS - 1);
    expect(text()).not.toContain("One more moment.");
    await wait(1);
    expect($("[role=status]")!.textContent).toBe(
      `Opening ${NAME}One more moment.`
    );
  });

  it("does not open: it says so, never a form, and Try again opens it", async () => {
    await draw(read(SILENT));
    await fail(new Error("Failed to fetch"));
    expect(h.refetched).toBe(1);
    expect(text()).toContain(`${NAME} didn’t open`);
    expect(text()).toContain("Your account didn’t answer.");
    expect(button("Allow")).toBeUndefined();
    await press("Try again");
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.input).toEqual({
      ...PARAMS,
      approve: true,
      podApproved: true,
    });
    expect(text()).not.toContain("didn’t open");
  });
});

describe("nothing answers", () => {
  const succeed = () =>
    act(async () => {
      (h.sent.at(-1)!.cb as Callbacks).onSuccess({ redirectTo: "#done" });
    });

  it("an Allow still out: failed after 20 s, and the retry reads again without sending a second", async () => {
    await draw(read(SILENT));
    await wait(GIVE_UP_AFTER_MS - 1);
    expect(button("Try again")).toBeUndefined();
    await wait(1);
    expect(text()).toContain(`${NAME} didn’t open`);
    expect(text()).toContain("Your account didn’t answer.");
    await press("Try again");
    expect(h.refetched).toBe(1);
    expect(h.sent).toHaveLength(1);
    expect($("[data-app-opening]")!.dataset.appOpening).toBe("app");
    // It gets the same patience again.
    await wait(GIVE_UP_AFTER_MS);
    expect(button("Try again")).toBeDefined();
    expect(h.sent).toHaveLength(1);
  });

  it("an Allow that answered and left the page here: the retry reads again, then sends", async () => {
    await draw(read(SILENT));
    await succeed();
    await wait(GIVE_UP_AFTER_MS);
    await press("Try again");
    expect(h.refetched).toBe(1);
    expect(h.sent).toHaveLength(2);
  });

  it("the retry's read does not answer: nothing is sent, and it says so again", async () => {
    await draw(read(SILENT));
    await succeed();
    await wait(GIVE_UP_AFTER_MS);
    h.refetch = async () => ({
      ...read(SILENT),
      isError: true,
      error: UNANSWERED.error,
    });
    await press("Try again");
    expect(text()).toContain(`${NAME} didn’t open`);
    expect(h.sent).toHaveLength(1);
  });

  it("a first read that never answers: failed after 20 s, Try again reads again", async () => {
    await draw(LOADING);
    await wait(GIVE_UP_AFTER_MS);
    expect(text()).toContain("The page didn’t open");
    await press("Try again");
    expect(h.refetched).toBe(1);
    expect(h.sent).toEqual([]);
  });

  it("speaks French", async () => {
    await draw(read(SILENT), "fr");
    await wait(GIVE_UP_AFTER_MS);
    expect(text()).toContain(`${NAME} ne s’est pas ouvert`);
    expect(button("Réessayer")).toBeDefined();
  });
});

describe("something to decide", () => {
  it("an app nobody approved: never named on the waiting screen, then its form", async () => {
    await draw(LOADING);
    await wait(SLOW_AFTER_MS);
    expect(document.body.innerHTML).not.toMatch(/atelier/i);
    // Even if a pod sent its picture along, the form never loads it.
    await draw(
      read({ decision: "consent", reason: "not_approved", icon: ICON })
    );
    expect($("[data-app-opening]")).toBeNull();
    expect(button("Allow")).toBeDefined();
    expect(button("Decline")).toBeDefined();
    expect($("img")).toBeNull();
    expect(h.sent).toEqual([]);
  });

  it("the approval ended meanwhile: the form, with why", async () => {
    await draw(read(SILENT));
    h.refetch = async () => {
      h.read = read({ decision: "consent", reason: "lapsed" });
      return h.read;
    };
    await fail({ data: { httpStatus: 412, reasonCode: "approval_changed" } });
    expect($("[data-app-opening]")).toBeNull();
    expect(text()).toContain("it changed since");
    expect(button("Allow")).toBeDefined();
    expect(h.sent).toHaveLength(1);
  });
});
