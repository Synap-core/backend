/**
 * A record's service doors: one "Open in <service>" door per external link
 * that carries a web address, nothing for none, and never a sentence that says
 * there is nothing (a list that was not read draws exactly what an empty one
 * does: no door). A non-web address is never a door.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { catalogProblems } from "@synap-core/types/i18n";
import { ServiceDoors } from "./service-doors";
import { serviceDoorsOf } from "./service-doors-model";
import { en, fr } from "./service-doors-copy";

vi.mock("../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});

const SPOTIFY = {
  provider: "spotify",
  externalId: "track:1",
  url: "https://open.spotify.com/track/1",
};
const SOUNDCLOUD = {
  provider: "soundcloud",
  externalId: "track:2",
  url: "https://soundcloud.com/a/b",
};

describe("a record's service doors", () => {
  it("draws one door per service, opening it there in a new tab", () => {
    const html = renderToStaticMarkup(
      <ServiceDoors links={[SPOTIFY, SOUNDCLOUD]} />
    );
    expect(html).toContain('href="https://open.spotify.com/track/1"');
    expect(html).toContain('href="https://soundcloud.com/a/b"');
    expect(html).toMatch(/Open in Spotify/i);
    expect(html).toMatch(/Open in SoundCloud/i);
    expect(html.match(/target="_blank"/g)).toHaveLength(2);
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(2);
  });

  it("draws nothing for none, for links with no address, and for an unread list", () => {
    for (const links of [
      [],
      [{ provider: "spotify", externalId: "x", url: null }],
      [{ provider: "spotify", externalId: "x" }],
      undefined,
      null,
    ]) {
      expect(renderToStaticMarkup(<ServiceDoors links={links} />)).toBe("");
    }
  });

  it("never makes a door of a non-web address, and names an unread list as unread", () => {
    expect(
      serviceDoorsOf([
        { provider: "spotify", url: "javascript:alert(1)" },
        { provider: "spotify", url: "file:///etc/passwd" },
        { provider: "spotify", url: "spotify:track:1" },
      ])
    ).toEqual([]);
    // Unread (null) is not the same answer as read-and-empty ([]).
    expect(serviceDoorsOf(undefined)).toBeNull();
    expect(serviceDoorsOf([])).toEqual([]);
  });

  it("one door per address", () => {
    expect(
      serviceDoorsOf([SPOTIFY, { ...SPOTIFY, externalId: "track:9" }])
    ).toHaveLength(1);
  });

  it("names the host of a service the pod does not know", () => {
    const html = renderToStaticMarkup(
      <ServiceDoors
        links={[
          {
            provider: "acme",
            externalId: "7",
            url: "https://app.acme.example/things/7",
            host: "app.acme.example",
          },
        ]}
      />
    );
    expect(html).toContain("· app.acme.example");
  });

  it("has a complete French catalog", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
