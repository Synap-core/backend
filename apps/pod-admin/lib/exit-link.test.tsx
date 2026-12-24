/**
 * `ExitLink` draws ONE link: a pod admin route in place, an https page in a
 * new tab. It hands nothing to another app (founder, 9 Dec 2026), so there is
 * no download offer and no "did the app open" watch left to test.
 *
 * pod-admin's vitest runs in node (no DOM): the markup is checked through
 * react-dom/server.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { ExitLink, externalProps } from "./exit-link";
import { openIn } from "./open-in";

const ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("ExitLink", () => {
  it("a pod admin route navigates in place, with no away arrow", () => {
    const html = renderToStaticMarkup(
      <ExitLink
        exit={openIn({ kind: "object", objectKind: "session", id: ID })}
        label="Open its session"
      />
    );
    expect(html).toContain(`href="/open/session/${ID}"`);
    expect(html).toContain("Open its session");
    expect(html).not.toContain("target=");
    expect(html).not.toContain("<svg");
  });

  it("an https page opens in a new tab and wears the away arrow", () => {
    const html = renderToStaticMarkup(
      <ExitLink
        exit={openIn({ kind: "guide", slug: "quickstart" })}
        label="Guide"
      />
    );
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("<svg");
  });

  it("renders the link alone: no second link beside it", () => {
    const html = renderToStaticMarkup(
      <ExitLink
        exit={openIn({ kind: "object", objectKind: "workspace", id: ID })}
        label="Open"
      />
    );
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).not.toContain("synap://");
    expect(html).not.toContain("/download/");
  });
});

describe("externalProps", () => {
  it("only an http(s) address opens a tab", () => {
    expect(externalProps("/open/session/x")).toEqual({});
    expect(externalProps("https://www.synap.live/guides/x")).toEqual({
      target: "_blank",
      rel: "noopener noreferrer",
    });
  });
});
