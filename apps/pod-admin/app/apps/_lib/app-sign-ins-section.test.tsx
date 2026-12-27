/**
 * The app page's "Signed in on N browsers" (backend 0587): the count, one row
 * per browser with its Sign out, "Sign out everywhere" only for several, and a
 * failed read never drawn as "signed in nowhere". Rendered with the query
 * mocked (react-dom/server; vitest runs in node), in English and in French.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import { catalogProblems, createT, type Locale } from "@synap-core/types/i18n";

// The mocks below are hoisted above every import: what they read is too.
const { state, mutation } = vi.hoisted(() => ({
  state: { data: undefined, isError: false, locale: "en" } as {
    data: unknown;
    isError: boolean;
    locale: Locale;
  },
  mutation: () => ({ mutate: () => {}, isPending: false }),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    apps: {
      signIns: {
        useQuery: () => ({
          data: state.data,
          isError: state.isError,
          isFetching: false,
          refetch: () => Promise.resolve(),
        }),
      },
      signOutBrowser: { useMutation: mutation },
      signOutEverywhere: { useMutation: mutation },
    },
  },
}));
vi.mock("../../../lib/i18n/locale-provider", () => ({
  useT: (catalogs: never) => createT(state.locale, catalogs),
}));

import { AppSignInsSection } from "./app-sign-ins-section";
import { en, fr } from "./copy";

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
const browser = (id: string, signedInAt: Date | null, lastActiveAt: Date) => ({
  id,
  signedInAt,
  lastActiveAt,
});
const html = (data: unknown, over: Partial<typeof state> = {}) => {
  Object.assign(state, { data, isError: false, locale: "en" }, over);
  return render(<AppSignInsSection publicId="app_1" appName="menteo.test" />);
};
const count = (text: string, part: string) => text.split(part).length - 1;

describe("where the person is signed in to an app", () => {
  it("one browser: its row and its Sign out, no Sign out everywhere", () => {
    const out = html([browser("a", ago(72), ago(2))]);
    expect(out).toContain("Signed in on 1 browser<");
    expect(out).toContain("Signed in 3d ago");
    expect(out).toContain("Last active 2h ago");
    expect(out).toContain("Sign out the browser last active 2h ago");
    expect(out).not.toContain(en["signIns.signOutAll"]);
  });

  it("several: a row each, and Sign out everywhere", () => {
    const out = html([
      browser("a", ago(72), ago(2)),
      browser("b", null, ago(30)),
    ]);
    expect(out).toContain("Signed in on 2 browsers<");
    expect(count(out, "Last active ")).toBe(2);
    // A sign-in whose date is no longer on record says so, never a made-up one.
    expect(out).toContain(en["signIns.signedInUnknown"]);
    expect(out).toContain(en["signIns.signOutAll"]);
  });

  it("nowhere, still loading, and a failed read are three different things", () => {
    const nowhere = html([]);
    expect(nowhere).toContain("Signed in on no browser");
    expect(nowhere).toContain("menteo.test keeps the access");

    const loading = html(undefined);
    expect(loading).toContain(en["signIns.loading"]);
    expect(loading).not.toContain("no browser");

    const failed = html(undefined, { isError: true });
    expect(failed).toContain(en["signIns.failed"]);
    expect(failed).not.toContain("no browser");
  });

  it("speaks French", () => {
    const out = html(
      [browser("a", ago(72), ago(2)), browser("b", ago(5), ago(3))],
      { locale: "fr" }
    );
    expect(out).toContain("Connecté sur 2 navigateurs");
    expect(out).toContain(fr["signIns.signOutAll"]);
    expect(out).not.toContain("Sign out");
  });

  it("the catalogs hold the same messages, well formed", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
