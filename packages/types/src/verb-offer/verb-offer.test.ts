import { describe, expect, it } from "vitest";
import {
  declaredInputs,
  lonelyShapeOf,
  LONELY_SHAPE_MAX_CHARS,
  offerValueOf,
  readVerbOffer,
} from "./index.js";

describe("lonelyShapeOf: the whole text is ONE thing with a shape", () => {
  it.each([
    ["mysite.com", "mysite.com"],
    ["  WWW.MySite.com ", "mysite.com"],
    ["mysite.com/", "mysite.com"],
    ["app.mysite.co.uk", "app.mysite.co.uk"],
    ["müller.de", "xn--mller-kva.de"],
    // `www.` is dropped only in front of a site, never when it is the site.
    ["www.com", "www.com"],
  ])("%s is a site", (typed, hostname) => {
    expect(lonelyShapeOf(typed)).toEqual({ kind: "hostname", hostname });
  });

  it.each([
    "",
    "me",
    "localhost",
    "192.168.1.1",
    "v1.2",
    "mysite.com/pricing",
    "mysite.com:8080",
    "mysite.com?x=1",
    "look at mysite.com",
    "-bad.com",
    "a..com",
    "javascript:alert(1)",
    "ftp://mysite.com",
    "mailto:ana@acme.com",
    "ana@",
    "@acme.com",
    "ana@localhost",
    "ana@acme.com,bob@acme.com",
    "Ana <ana@acme.com>",
    "https://",
  ])("%j has none", (typed) => {
    expect(lonelyShapeOf(typed)).toBeNull();
  });

  it("an email address keeps its name as typed, its site in lower case", () => {
    expect(lonelyShapeOf("Ana.B+x@Acme.COM")).toEqual({
      kind: "email",
      email: "Ana.B+x@acme.com",
    });
  });

  it("a link keeps its address; only one that names a site and nothing in it is a domain too", () => {
    expect(lonelyShapeOf("https://www.mysite.com")).toEqual({
      kind: "link",
      url: "https://www.mysite.com",
      hostname: "mysite.com",
    });
    for (const url of [
      "https://mysite.com/a",
      "https://mysite.com/?q=1",
      "https://mysite.com/#x",
      "https://mysite.com:8443/",
      "https://me:pw@mysite.com/",
      "http://localhost:3000/x",
    ])
      expect(lonelyShapeOf(url)).toEqual({ kind: "link", url, hostname: null });
  });

  it("reads nothing over the Library's length", () => {
    const at = "https://e.co/";
    expect(
      lonelyShapeOf(at + "a".repeat(LONELY_SHAPE_MAX_CHARS - at.length))
    ).not.toBeNull();
    expect(lonelyShapeOf(at + "a".repeat(LONELY_SHAPE_MAX_CHARS))).toBeNull();
  });
});

describe("offerValueOf: a shape fills only an offer that accepts it", () => {
  const site = lonelyShapeOf("mysite.com")!;
  const mail = lonelyShapeOf("ana@acme.com")!;
  const page = lonelyShapeOf("https://mysite.com/a")!;

  it("never an email's site as a domain, never a page as one", () => {
    expect(offerValueOf(site, "hostname")).toBe("mysite.com");
    expect(offerValueOf(site, "email")).toBeNull();
    expect(offerValueOf(mail, "email")).toBe("ana@acme.com");
    expect(offerValueOf(mail, "hostname")).toBeNull();
    expect(offerValueOf(page, "hostname")).toBeNull();
  });
});

describe("readVerbOffer: a declaration that works, or none", () => {
  const offer = { text: "Find it", input: "name", accepts: "hostname" };
  const map = { name: "string?", page: "number?", file: "file:url?" };

  it("reads it against either way of writing parameters, extra keys dropped", () => {
    // A package cannot say where it came from: the installer does.
    expect(readVerbOffer({ ...offer, more: 1, source: "synap" }, map)).toEqual(
      offer
    );
    expect(
      readVerbOffer(offer, {
        type: "object",
        properties: { name: { type: "string" } },
      })
    ).toEqual(offer);
  });

  it.each([
    ["no offer", undefined],
    ["words alone", "Find it"],
    ["empty words", { ...offer, text: "  " }],
    ["words too long", { ...offer, text: "x".repeat(41) }],
    ["a second line", { ...offer, text: "Find\nit" }],
    ["a hidden bidi mark", { ...offer, text: "Find \u202Eti" }],
    ["a shape this pod does not know", { ...offer, accepts: "phone" }],
    ["a link, which `urls` declares", { ...offer, accepts: "uri" }],
    ["an input the verb does not have", { ...offer, input: "zone" }],
    ["an input that is not text", { ...offer, input: "page" }],
    ["a pod file", { ...offer, input: "file" }],
  ])("none for %s", (_why, raw) => {
    expect(readVerbOffer(raw, map)).toBeNull();
  });

  it("a parameter named `type` is a parameter, not JSON Schema", () => {
    expect(declaredInputs({ type: "string?", name: "string" })).toEqual([
      { name: "type", type: "string", required: false },
      { name: "name", type: "string", required: true },
    ]);
  });
});
