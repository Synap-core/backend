// @vitest-environment jsdom
/**
 * A page translated by the browser (Chrome wraps each text node in <font>)
 * keeps working: React's next insert or remove does not throw. The first test
 * starts with the crash itself, on an unpatched DOM. Not covered: a real
 * browser's translator.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
  installTranslationGuard,
  tolerantInsertBefore,
  tolerantRemoveChild,
} from "./translation-guard";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type N = { parentNode: unknown };

/**
 * What a browser's translator does to a whole page: every text node leaves its
 * place for a <font> holding the translated words, in whatever language.
 */
function translate(page: Element): void {
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walk.nextNode()) texts.push(walk.currentNode as Text);
  for (const text of texts) {
    const outer = document.createElement("font");
    const inner = document.createElement("font");
    inner.textContent = `[${text.data}]`;
    outer.appendChild(inner);
    text.replaceWith(outer);
  }
}

/** A form's shape: a line comes and goes before bare text, a label changes. */
function Form({ words }: { words: readonly [string, string, string] }) {
  const [step, setStep] = useState(0);
  const [submit, failed, busy] = words;
  return (
    <form>
      <p>
        {step % 2 ? <b>{failed}</b> : null}
        {submit}
        {step % 2 ? null : <i>{step}</i>}
      </p>
      <button type="button" onClick={() => setStep(step + 1)}>
        {step % 2 ? busy : submit}
      </button>
    </form>
  );
}

const ENGLISH = ["Sign in", "Wrong password", "Signing in…"] as const;

/** Draw, translate, then press the form's button `presses` times. */
async function translatedThenPressed(
  words: readonly [string, string, string],
  presses: number
): Promise<string> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<Form words={words} />));
  let page = "";
  for (let i = 0; i < presses; i++) {
    translate(host);
    await act(async () => host.querySelector("button")!.click());
    page = host.textContent ?? "";
  }
  await act(async () => root.unmount());
  host.remove();
  return page;
}

describe("a translated page", () => {
  it("crashes React without the guard, and not with it", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(translatedThenPressed(ENGLISH, 1)).rejects.toThrow();
    quiet.mockRestore();
    installTranslationGuard();
    expect(await translatedThenPressed(ENGLISH, 1)).toContain("Wrong password");
  });

  it.each([
    ["French", ["Se connecter", "Mot de passe incorrect", "Connexion…"]],
    ["Japanese", ["サインイン", "パスワードが違います", "サインイン中…"]],
    ["Arabic", ["تسجيل الدخول", "كلمة المرور خاطئة", "جارٍ الدخول…"]],
  ] as const)(
    "in %s: translated again and again, it still answers",
    async (_language, words) => {
      expect(await translatedThenPressed(words, 5)).toContain(words[1]);
    }
  );

  it("is guarded from the root layout, outside the providers", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const layout = readFileSync(join(here, "../app/layout.tsx"), "utf8");
    const mounted = layout.indexOf("<TranslationGuard />");
    expect(mounted).toBeGreaterThan(-1);
    expect(mounted).toBeLessThan(layout.indexOf("<Providers"));
  });
});

describe("the two patched calls", () => {
  it("removeChild: a child still inside the parent is removed", () => {
    const parent = {};
    const child: N = { parentNode: parent };
    let called = 0;
    const fn = tolerantRemoveChild<N>((c) => {
      called++;
      return c;
    });
    expect(fn.call(parent, child)).toBe(child);
    expect(called).toBe(1);
  });

  it("removeChild: a child moved by a translator is left alone, no throw", () => {
    const child: N = { parentNode: {} };
    const fn = tolerantRemoveChild<N>(() => {
      throw new Error("NotFoundError");
    });
    expect(fn.call({}, child)).toBe(child);
  });

  it("insertBefore: a moved reference never drops the new node", () => {
    const parent = {};
    const node: N = { parentNode: null };
    const wrapper: N = { parentNode: parent }; // the translator's <font>
    const still: N = { parentNode: parent };
    const at: (N | null)[] = [];
    const fn = tolerantInsertBefore<N>((n, ref) => {
      at.push(ref);
      return n;
    });
    fn.call(parent, node, still); // untouched page
    fn.call(parent, node, null);
    fn.call(parent, node, { parentNode: wrapper }); // moved inside a wrapper
    fn.call(parent, node, { parentNode: null }); // replaced: taken out
    expect(at).toEqual([still, null, wrapper, null]);
  });
});
