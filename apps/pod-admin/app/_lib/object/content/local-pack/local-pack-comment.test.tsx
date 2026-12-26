/**
 * The banner's Comment, drawn:
 *  1. the Comment button is ABSENT while the dev server names no work
 *     session, and present (before Stop) once it does;
 *  2. a failed `comments.list` read draws the failed-read banner with Retry,
 *     never the empty words, through the same model the popover uses.
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createT } from "@synap-core/types/i18n";
import type { LocalPackContextValue } from "./local-pack-provider";
import type { LocalPackConnection } from "./local-pack-model";
import { en, fr } from "./copy";
import { LocalPackBanner } from "./local-pack-banner";
import { CommentList } from "./local-pack-comment";
import { commentListView } from "./local-pack-comment-model";

const h = vi.hoisted(() => ({ pack: null as unknown }));

vi.mock("./local-pack-provider", () => ({
  useLocalPack: () => h.pack,
}));

const SESSION = "ec135c9f-2a8a-4aa8-a821-7020407315a2";
const t = createT("en", { en, fr });

function connection(session: { id: string } | null): LocalPackConnection {
  return {
    state: "drawing",
    read: {
      status: {
        bundle: {
          slug: "synap-renderers",
          version: "0.4.2",
          setSha256: "a".repeat(64),
          reactVersion: "19",
        },
        defaults: {},
        installed: [],
        requires: null,
        build: { state: "ok", version: "0.4.2", at: "", warnings: [] },
        session,
      },
      manifest: { setSha256: "a".repeat(64), kitExports: [], modules: [] },
      unmet: [],
      builtAt: null,
    },
  };
}

function banner(session: { id: string } | null): string {
  const pack: Partial<LocalPackContextValue> = {
    available: true,
    settings: { url: "http://localhost:4777", use: { mode: "everything" } },
    tab: null,
    connection: connection(session),
    detail: null,
    retry: () => undefined,
    stop: () => undefined,
  };
  h.pack = pack;
  return renderToStaticMarkup(createElement(LocalPackBanner));
}

describe("the banner's Comment button", () => {
  it("is absent while no work session is known", () => {
    const html = banner(null);
    expect(html).toContain(t("localPack.stop"));
    expect(html).not.toContain("data-local-pack-comment");
    expect(html).not.toContain(`>${t("localPack.comment")}<`);
  });

  it("is present, before Stop, once the dev server names a session", () => {
    const html = banner({ id: SESSION });
    const comment = html.indexOf("data-local-pack-comment");
    expect(comment).toBeGreaterThan(-1);
    expect(html).toContain(t("localPack.comment"));
    expect(comment).toBeLessThan(html.indexOf(`>${t("localPack.stop")}<`));
  });
});

describe("the popover's list", () => {
  const draw = (query: Parameters<typeof commentListView>[0]) =>
    renderToStaticMarkup(
      createElement(CommentList, {
        view: commentListView(query, "me"),
        t,
        locale: "en",
        now: Date.now(),
        roomHref: `/open/session/${SESSION}`,
        onRetry: () => undefined,
        retrying: false,
      })
    );

  it("a failed read shows the error with Retry, not the empty words", () => {
    const html = draw({ isError: true, data: undefined });
    expect(html).toContain(t("localPack.comment.listFailed"));
    expect(html).toContain('role="alert"');
    expect(html).not.toContain(t("localPack.comment.empty"));
  });

  it("no comment yet explains where comments go", () => {
    const html = draw({
      isError: false,
      data: { counts: { open: 0 }, threads: [] },
    });
    expect(html).toContain(t("localPack.comment.empty"));
    expect(html).not.toContain(t("localPack.comment.listFailed"));
  });
});
