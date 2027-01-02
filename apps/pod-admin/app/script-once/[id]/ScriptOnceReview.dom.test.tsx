// @vitest-environment jsdom
/**
 * The script-once card, mounted and pressed. The pod's reads and writes are
 * stubs; every write is recorded. Cases, one per promise of the page:
 *  - the card shows who asks, which computer, what for, the time limit, the
 *    WHOLE script (nothing folded), the agent's `touches` with its note, and
 *    the honest limit in full, all before the Approve button;
 *  - the key field is masked, empty, kept from autofill and password managers;
 *  - Approve sends exactly the card's binding and the key, and the key is
 *    gone from the page, in flight and after, and from the address;
 *  - Refuse is as easy as Approve (same size) and clears the key;
 *  - a changed, answered, refused, expired, running, done or failed request
 *    is said and offers no Approve.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SCRIPT_ONCE_HONEST_LIMIT } from "@synap-core/types/host-jobs";
import { fr } from "./copy";

const ID = "6f1c2a3b-0000-4000-8000-000000000001";
const KEY = "cf-KEY_9Zq81xLmNo-never-shown-again";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  sent: [] as Array<{ path: string; input: unknown }>,
  /** Held open so the page can be read while an approval is in flight. */
  gate: null as null | { release: () => void; fail: (e: unknown) => void },
  hold: false,
  resets: 0,
  approveError: null as unknown,
  invalidated: 0,
}));

vi.mock("../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.answers.get(path),
            isLoading: false,
            isError: false,
            error: null,
            refetch: async () => ({ data: h.answers.get(path) }),
          });
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              h.sent.push({ path, input });
              return {
                id: ID,
                state: path.endsWith("stop") ? "stopping" : "refused",
              };
            },
          });
        if (key === "useUtils") return () => leaf("utils");
        if (key === "invalidate")
          return () => {
            h.invalidated += 1;
            return Promise.resolve();
          };
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("../../_lib/presence/use-sensitive-actions", () => ({
  useApproveScriptOnce: () => ({
    isPending: false,
    reset: () => {
      h.resets += 1;
    },
    mutateAsync: async (input: unknown) => {
      h.sent.push({ path: "scriptOnce.approve", input });
      if (h.approveError) throw h.approveError;
      if (h.hold)
        await new Promise<void>((release, fail) => {
          h.gate = { release, fail };
        });
      return { id: ID, state: "queued" };
    },
  }),
}));
vi.mock("../../_lib/presence/presence-model", () => ({
  PresenceDeclined: class PresenceDeclined extends Error {},
}));
vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "member",
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => `/script-once/${ID}`,
  useRouter: () => ({ push() {}, replace() {} }),
}));

import { ScriptOnceReview } from "./ScriptOnceReview";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

/** A long script: many lines, one very long line, tabs, no trailing newline. */
const SCRIPT = [
  "#!/bin/sh",
  ...Array.from({ length: 60 }, (_, i) => `echo "step ${i}"`),
  `curl -H "Authorization: Bearer $CF_API_TOKEN" https://api.example.test/${"x".repeat(300)}`,
  "\tcloudflared tunnel run",
].join("\n");

const card = (over: Record<string, unknown> = {}) => ({
  id: ID,
  purpose: "Open a Cloudflare tunnel on the server",
  whereToFind: "Cloudflare dashboard, API tokens",
  interpreter: "sh",
  script: SCRIPT,
  scriptSha256: "a".repeat(64),
  envName: "CF_API_TOKEN",
  timeoutSeconds: 90,
  useMyLogins: false,
  touches: ["/etc/cloudflared/config.yml", "network"],
  computer: { id: "m1", name: "Devbox", seat: "antoine" },
  binding: "b".repeat(64),
  askedBy: { id: "ag1", name: "Claude" },
  sessionId: null,
  askedAt: "2026-12-29T10:00:00.000Z",
  expiresAt: "2026-12-29T10:30:00.000Z",
  honestLimit: SCRIPT_ONCE_HONEST_LIMIT,
  touchesNote:
    "The agent's own claim of what the script touches. Nothing checks it: read the script.",
  ...over,
});
const status = (state: string, over: Record<string, unknown> = {}) => ({
  id: ID,
  state,
  exitCode: null,
  durationMs: null,
  reason: null,
  ...over,
});
function pod(
  state: string,
  c: Record<string, unknown> | null = card(),
  over = {}
) {
  h.answers.set("scriptOnce.status", status(state, over));
  h.answers.set("scriptOnce.awaiting", c ? [c] : []);
}

let root: Root | null = null;
async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<ScriptOnceReview jobId={ID} podHost="pod.example.test" />);
  });
}
beforeEach(() => {
  h.answers.clear();
  h.sent.length = 0;
  h.gate = null;
  h.hold = false;
  h.resets = 0;
  h.approveError = null;
  h.invalidated = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const text = () => document.body.textContent ?? "";
const button = (label: RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    label.test(b.textContent ?? "")
  );
const keyField = () =>
  document.querySelector<HTMLInputElement>('input[type="password"]');
function type(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(b: HTMLButtonElement | undefined) {
  expect(b, "the button exists").toBeDefined();
  await act(async () => {
    b!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}
/** Every place a typed key could be found on the page. */
function keyAnywhere(): string[] {
  const found: string[] = [];
  if (document.documentElement.outerHTML.includes(KEY)) found.push("markup");
  for (const i of document.querySelectorAll("input, textarea"))
    if ((i as HTMLInputElement).value.includes(KEY)) found.push("a field");
  if (location.href.includes(KEY)) found.push("the address");
  if (JSON.stringify({ ...localStorage }).includes(KEY)) found.push("local");
  if (JSON.stringify({ ...sessionStorage }).includes(KEY))
    found.push("session");
  return found;
}

describe("the card", () => {
  it("shows who asks, which computer, what for, the limit and the WHOLE script, then touches with its note, then the honest limit in full, all before Approve", async () => {
    pod("awaiting_approval");
    await mount();
    const body = text();
    expect(body).toContain("Claude asks to run a script once");
    expect(body).toContain("Devbox");
    // Two computers with one name differ: the id and the OS user are drawn.
    expect(body).toContain("m1");
    expect(body).toContain("antoine");
    expect(body).toContain("Open a Cloudflare tunnel on the server");
    expect(body).toContain("Cloudflare dashboard, API tokens");
    expect(body).toContain("90 seconds");
    expect(body).toContain("CF_API_TOKEN");

    // The script: plain text, exact, numbered, wrapped, nothing cut or capped.
    const list = document.querySelector<HTMLElement>(
      "[data-script-once-script]"
    )!;
    expect(list.tagName).toBe("OL");
    expect(
      [...list.querySelectorAll("li code")].map((c) => c.textContent).join("\n")
    ).toBe(SCRIPT);
    expect(list.className).toMatch(/font-mono/);
    expect(list.className).not.toMatch(/truncate|line-clamp|overflow-|max-h-/);
    const code = list.querySelector("li code")!;
    expect(code.className).toMatch(/whitespace-pre-wrap/);
    expect(code.className).toMatch(/overflow-wrap:anywhere/);
    expect(list.getAttribute("aria-label")).toMatch(/63 lines/);
    expect(
      document.querySelector("[data-script-once-lines]")!.textContent
    ).toBe("63 lines");
    expect(list.querySelector('[data-line="63"]')).not.toBeNull();
    // Nothing folded: no disclosure on the page at all.
    expect(document.querySelector("[aria-expanded], details")).toBeNull();
    const pre = list;

    // The agent's claim, with the pod's note that nothing checks it.
    expect(body).toContain("/etc/cloudflared/config.yml");
    expect(body).toContain("Nothing checks it: read the script.");

    // The honest limit: the pod's words, whole, visible without a click.
    const limit = document.querySelector<HTMLElement>(
      "[data-script-once-limit]"
    )!;
    expect(limit.textContent).toBe(SCRIPT_ONCE_HONEST_LIMIT);

    // Order: facts, script, touches, limit, key, then the verbs.
    const approve = button(/Approve and run once/)!;
    const before = (a: Node, b: Node) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(pre, limit)).toBe(true);
    expect(before(limit, keyField()!)).toBe(true);
    expect(before(limit, approve)).toBe(true);
    expect(body.indexOf("Nothing checks it")).toBeLessThan(
      body.indexOf("The pod never shows this key")
    );
  });

  it("has a masked, empty key field kept from autofill and password managers, outside any form", async () => {
    pod("awaiting_approval");
    await mount();
    const key = keyField()!;
    expect(key.type).toBe("password");
    expect(key.value).toBe("");
    expect(key.getAttribute("autocomplete")).toBe("new-password");
    // HeroUI puts a data attribute on the input or on its wrapper.
    expect(document.querySelector('[data-1p-ignore="true"]')).not.toBeNull();
    expect(document.querySelector('[data-lpignore="true"]')).not.toBeNull();
    expect(key.getAttribute("spellcheck")).toBe("false");
    expect(document.querySelector("form")).toBeNull();
    // Labelled for a screen reader.
    expect(document.body.querySelector("label")?.textContent).toMatch(
      /Key for the script/
    );
    // Approve waits for a key; Refuse never does.
    expect(button(/Approve and run once/)!.disabled).toBe(true);
    expect(button(/Refuse/)!.disabled).toBe(false);
  });

  it("Approve and Refuse are the same size: one decision-verb class set, both always drawn", async () => {
    pod("awaiting_approval");
    await mount();
    const a = button(/Approve and run once/)!;
    const r = button(/Refuse/)!;
    for (const c of ["min-h-11", "w-full", "sm:w-auto"]) {
      expect(a.className).toContain(c);
      expect(r.className).toContain(c);
    }
  });
});

describe("the person's logins", () => {
  const logins = () =>
    document.querySelector<HTMLElement>("[data-script-once-logins]")!;
  it("false: says it runs in an empty private folder, without the logins, before the script", async () => {
    pod("awaiting_approval", card({ useMyLogins: false }));
    await mount();
    expect(logins().getAttribute("data-script-once-logins")).toBe("no");
    expect(logins().textContent).toBe(
      "This script runs in an empty private folder, without your logins."
    );
    expect(text()).not.toContain("can use your logins");
    expect(
      logins().compareDocumentPosition(
        document.querySelector("[data-script-once-script]")!
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
  it("true: says it can use the logins on this computer and read the files, before the script", async () => {
    pod("awaiting_approval", card({ useMyLogins: true }));
    await mount();
    expect(logins().getAttribute("data-script-once-logins")).toBe("yes");
    expect(logins().textContent).toBe(
      "This script can use your logins on this computer (GitHub, SSH, cloud tools) and read your files."
    );
    expect(text()).not.toContain("without your logins");
    expect(
      logins().compareDocumentPosition(
        document.querySelector("[data-script-once-script]")!
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
  it("the French catalog has both sentences, word for word", () => {
    expect(fr["logins.yes"]).toBe(
      "Ce script peut utiliser tes connexions sur cet ordinateur (GitHub, SSH, outils cloud) et lire tes fichiers."
    );
    expect(fr["logins.no"]).toBe(
      "Ce script tourne dans un dossier vide, sans tes connexions."
    );
  });
});

describe("what the agent wrote, and what looks odd in the script", () => {
  it("quotes the purpose and the place to find the key as the agent's own words, never as a link", async () => {
    pod(
      "awaiting_approval",
      card({
        purpose: "See https://evil.test/login now",
        whereToFind: "http://evil.test",
      })
    );
    await mount();
    const quote = document.querySelector("blockquote")!;
    expect(quote.textContent).toBe("See https://evil.test/login now");
    expect(text()).toMatch(/Claude says it is for:/);
    expect(document.querySelector("a")).toBeNull();
  });

  it("a request filed with the person's API key says so, and does not call it 'You'", async () => {
    pod(
      "awaiting_approval",
      card({ askedBy: { id: null, name: "Your API key" } })
    );
    await mount();
    expect(text()).toContain(
      "A request filed with your API key asks to run a script once"
    );
    expect(text()).toContain("No agent is named");
    expect(text()).not.toMatch(/\bYou asks\b/);
  });

  it("names a long run of spaces and a long run of blank lines, and marks the spaces", async () => {
    const script = `echo a${" ".repeat(30)}b\n${"\n".repeat(7)}echo c`;
    pod("awaiting_approval", card({ script }));
    await mount();
    const runs = document.querySelector(
      "[data-script-once-runs]"
    )!.textContent!;
    expect(runs).toMatch(/Line 1 has 30 spaces in a row/);
    expect(runs).toMatch(/Lines 2 to 8 are blank: 7 blank lines in a row/);
    expect(document.querySelector("mark[data-long-spaces]")!.textContent).toBe(
      " ".repeat(30)
    );
    // Marked, not changed: the script is still whole.
    expect(
      [...document.querySelectorAll("[data-script-once-script] li code")]
        .map((c) => c.textContent)
        .join("\n")
    ).toBe(script);
  });

  it("a plain script has no warning list", async () => {
    pod("awaiting_approval");
    await mount();
    expect(document.querySelector("[data-script-once-runs]")).toBeNull();
  });
});

describe("approving", () => {
  it("sends exactly the card's binding and the key once, and the key is gone from the page while sending and after", async () => {
    pod("awaiting_approval");
    h.hold = true;
    await mount();
    type(keyField()!, KEY);
    expect(keyField()!.value).toBe(KEY);
    expect(button(/Approve and run once/)!.disabled).toBe(false);

    await press(button(/Approve and run once/));
    // In flight: what was sent is what the card carried; the key is nowhere.
    expect(h.sent).toEqual([
      {
        path: "scriptOnce.approve",
        input: { jobId: ID, binding: "b".repeat(64), secret: KEY },
      },
    ]);
    expect(h.gate, "the call is still in flight").not.toBeNull();
    expect(keyAnywhere()).toEqual([]);
    expect(keyField()?.value ?? "").toBe("");

    await act(async () => h.gate!.release());
    // After: the door's input was dropped, and the page says where it stands.
    expect(h.resets).toBeGreaterThan(0);
    expect(keyAnywhere()).toEqual([]);
    expect(text()).toContain("Approved. Waiting for the computer");
    expect(button(/Approve and run once/)).toBeUndefined();
    expect(keyField()).toBeNull();
  });

  it("a refused or declined approval still leaves no key behind, and says so plainly", async () => {
    pod("awaiting_approval");
    h.approveError = { data: { reasonCode: "computer_off" } };
    await mount();
    type(keyField()!, KEY);
    await press(button(/Approve and run once/));
    expect(keyAnywhere()).toEqual([]);
    expect(keyField()!.value).toBe("");
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(
      /off or not connected/
    );
  });

  it("an answer that never came back does not say 'nothing ran': it says it cannot tell, and reads the request again", async () => {
    pod("awaiting_approval");
    h.approveError = new Error("fetch failed");
    await mount();
    type(keyField()!, KEY);
    await press(button(/Approve and run once/));
    const said = document.querySelector('[role="alert"]')!.textContent!;
    expect(said).toMatch(/can’t tell whether this was approved/);
    expect(said).not.toMatch(/nothing ran|wasn’t approved/i);
    expect(keyAnywhere()).toEqual([]);
    expect(h.invalidated).toBeGreaterThan(0);
  });

  it("the pod saying the request changed since it was shown: said, and no Approve", async () => {
    pod("awaiting_approval");
    h.approveError = { data: { reasonCode: "changed_since_shown" } };
    await mount();
    type(keyField()!, KEY);
    await press(button(/Approve and run once/));
    expect(text()).toContain("This request changed");
    expect(button(/Approve/)).toBeUndefined();
    expect(keyField()).toBeNull();
    expect(button(/Read it again/)).toBeDefined();
    expect(keyAnywhere()).toEqual([]);
  });

  it("the page keeps no key in the address and writes none to storage or the console", async () => {
    pod("awaiting_approval");
    const logged: unknown[][] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (m) =>
        vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a))
    );
    await mount();
    type(keyField()!, KEY);
    await press(button(/Approve and run once/));
    for (const s of spies) s.mockRestore();
    expect(JSON.stringify(logged)).not.toContain(KEY);
    expect(keyAnywhere()).toEqual([]);
  });

  it("leaving or hiding the page empties the field", async () => {
    pod("awaiting_approval");
    await mount();
    type(keyField()!, KEY);
    expect(keyField()!.value).toBe(KEY);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(keyField()!.value).toBe("");
    expect(keyAnywhere()).toEqual([]);
  });
});

describe("refusing", () => {
  it("sends the refusal for the job, clears any typed key and shows the outcome", async () => {
    pod("awaiting_approval");
    await mount();
    type(keyField()!, KEY);
    await press(button(/Refuse/));
    expect(h.sent).toEqual([
      { path: "scriptOnce.refuse", input: { jobId: ID } },
    ]);
    expect(keyAnywhere()).toEqual([]);
    expect(keyField()?.value ?? "").toBe("");
  });
});

describe("a request that is not waiting for the person", () => {
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ["queued", {}, /Approved\. Waiting for the computer/],
    ["running", {}, /Running now/],
    [
      "succeeded",
      { exitCode: 0, durationMs: 1500 },
      /ran on the computer and finished in 1\.5 s/,
    ],
    [
      "failed",
      { exitCode: 2, durationMs: 800 },
      /did not finish well on the computer \(exit code 2\)/,
    ],
    ["refused", {}, /Nothing ran/],
    ["expired", {}, /ran out of time/],
  ];
  it.each(cases)(
    "%s: said plainly, and no Approve or key field",
    async (state, over, words) => {
      pod(state, null, over);
      await mount();
      expect(text()).toMatch(words);
      expect(button(/Approve/)).toBeUndefined();
      expect(button(/Refuse/)).toBeUndefined();
      expect(keyField()).toBeNull();
      // Said when it changes, for a screen reader.
      expect(document.querySelector('[role="status"]')).not.toBeNull();
      // The agent learns the outcome only.
      expect(text()).toMatch(/does not see the key/);
    }
  );

  it.each(["queued", "running"])(
    "%s offers a Stop, which asks the pod and says what it can and cannot do",
    async (state) => {
      pod(state, null);
      await mount();
      expect(text()).toMatch(
        state === "queued" ? /It has not started/ : /already has the key/
      );
      await press(button(/Stop it/));
      expect(h.sent).toEqual([
        { path: "scriptOnce.stop", input: { jobId: ID } },
      ]);
      expect(text()).toMatch(/Stop asked|Stopped/);
    }
  );

  it.each(["succeeded", "failed", "refused", "expired"])(
    "%s offers no Stop",
    async (state) => {
      pod(state, null);
      await mount();
      expect(button(/Stop it/)).toBeUndefined();
    }
  );

  it("a request that is not this person's, or has a wrong link, is `not here`", async () => {
    h.answers.set("scriptOnce.status", null);
    await mount();
    expect(text()).toContain("This request isn’t here");
    expect(button(/Approve/)).toBeUndefined();
  });

  it("a card that is no longer the one read offers no Approve until it is read again", async () => {
    pod("awaiting_approval");
    await mount();
    expect(button(/Approve and run once/)).toBeDefined();
    type(keyField()!, KEY);
    // The pod's next read: the same request, edited.
    pod(
      "awaiting_approval",
      card({ binding: "c".repeat(64), script: "rm -rf ~" })
    );
    await act(async () => {
      root!.render(<ScriptOnceReview jobId={ID} podHost="pod.example.test" />);
    });
    expect(text()).toContain("This request changed");
    expect(button(/Approve/)).toBeUndefined();
    expect(text()).not.toContain("rm -rf ~");
    // The typed key does not wait behind the notice.
    expect(keyAnywhere()).toEqual([]);
  });
});
