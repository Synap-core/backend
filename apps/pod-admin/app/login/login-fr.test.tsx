// @vitest-environment jsdom
/**
 * `/login` for a French reader: the catalogs say the same things in both
 * languages, and the page, as first drawn, holds none of the English source.
 * The reader's language is the browser's, passed by the server page
 * (`ReaderLocaleScope`), as on the invite.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  catalogProblems,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";

vi.mock("next/navigation", () => ({
  usePathname: () => "/login",
  useRouter: () => ({ replace() {}, push() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../lib/trpc", () => ({
  trpc: { users: { me: { useQuery: () => ({ data: undefined }) } } },
}));

import { en as libEn, fr as libFr } from "../../lib/sign-in-copy";
import { cookieScopeCopy, unconfirmedSessionCopy } from "../../lib/kratos-flow";
import { signInAgainReason } from "../../lib/login-hint";
import { ReaderLocaleScope } from "../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { LoginForm } from "./LoginForm";

/** Does `text` hold `word` as whole words (not inside a longer French word)? */
function holdsWords(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}])${escaped}([^\\p{L}]|$)`, "u").test(text);
}

afterEach(() => setAmbientCatalogLocale("en"));

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** English source strings (no placeholder) that French does not share. */
function englishOnly(
  source: Record<string, string>,
  french: Record<string, string>
) {
  return Object.entries(source)
    .filter(
      ([key, value]) =>
        value.length >= 8 && !value.includes("{") && french[key] !== value
    )
    .map(([, value]) => value);
}

describe("sign-in catalogs", () => {
  it("translate every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    expect(catalogProblems({ en: libEn, fr: libFr })).toEqual([]);
  });
});

describe("/login in French", () => {
  const RETURN = "/oauth/consent?client_id=synap-desktop&prompt=login";

  it("draws the first paint with none of the English source", () => {
    for (const refresh of [false, true]) {
      const out = text(
        renderToStaticMarkup(
          <ReaderLocaleScope readerLocale="fr">
            <LoginForm
              returnTo={RETURN}
              initialFlowId={null}
              refresh={refresh}
              serverSession="none"
            />
          </ReaderLocaleScope>
        )
      );
      expect(out).toContain(fr[refresh ? "header.confirm" : "header.signIn"]);
      expect(out).toContain(fr["loading"]);
      for (const word of englishOnly(en, fr))
        expect(holdsWords(out, word)).toBe(false);
      expect(out).not.toContain("asks you to confirm");
    }
  });

  it("the re-confirmation names the app in French", () => {
    setAmbientCatalogLocale("fr");
    expect(signInAgainReason(RETURN)).toBe(
      "Synap Desktop vous demande de confirmer que c’est bien vous."
    );
    expect(signInAgainReason("/settings/security")).toBe(
      libFr["signInAgain.settings"]
    );
  });

  it("the refusals say French words", () => {
    setAmbientCatalogLocale("fr");
    const said = [
      cookieScopeCopy().title,
      cookieScopeCopy().body,
      ...[
        { kind: "signed_out" as const },
        { kind: "rate_limited" as const, retryAfterSeconds: 3 },
        { kind: "unavailable" as const },
      ].flatMap((f) => {
        const c = unconfirmedSessionCopy(f);
        return [c.title, c.body, c.actionLabel];
      }),
    ].join(" ");
    for (const word of englishOnly(libEn, libFr)) {
      expect(holdsWords(said, word)).toBe(false);
    }
    expect(said).toContain("3 secondes");
  });
});
