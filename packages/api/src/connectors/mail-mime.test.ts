import { describe, expect, it } from "vitest";
import { encodeMailHeader, isMailAddress, plainMailRaw } from "./mail-mime.js";

const decodeWords = (value: string) =>
  value
    .split("\r\n ")
    .map((w) => {
      const m = /^=\?UTF-8\?B\?([A-Za-z0-9+/=]*)\?=$/.exec(w);
      return m ? Buffer.from(m[1]!, "base64").toString("utf8") : w;
    })
    .join("");
const mail = (over: Partial<Parameters<typeof plainMailRaw>[0]> = {}) =>
  Buffer.from(
    plainMailRaw({
      to: "tom@example.test",
      subject: "Hello",
      body: "Hi",
      ...over,
    }),
    "base64url"
  ).toString("utf8");

describe("an email's subject", () => {
  it("plain letters stay as they are; accents are encoded and read back the same", () => {
    expect(encodeMailHeader("Invoice 24")).toBe("Invoice 24");
    const subject = "Relance : facture 2026-024 échue le 2 décembre (640 €)";
    const encoded = encodeMailHeader(subject);
    expect(encoded).toMatch(/^[\x20-\x7e\r\n]+$/);
    expect(decodeWords(encoded)).toBe(subject);
  });

  it("a long one is cut into words of at most 75 characters, never inside a letter", () => {
    const subject = "é😀".repeat(60);
    const encoded = encodeMailHeader(subject);
    for (const word of encoded.split("\r\n "))
      expect(word.length).toBeLessThanOrEqual(75);
    expect(decodeWords(encoded)).toBe(subject);
  });

  it("text that looks encoded is sent as the text it is", () => {
    expect(decodeWords(encodeMailHeader("=?UTF-8?B?SGk=?="))).toBe(
      "=?UTF-8?B?SGk=?="
    );
  });

  it("no value adds a header line", () => {
    const raw = mail({ subject: "Hi\r\nBcc: other@example.test" });
    const head = raw.slice(0, raw.indexOf("\r\n\r\n"));
    expect(head).not.toMatch(/^Bcc:/m);
    expect(() => mail({ to: "a@x.test\r\nBcc: b@x.test" })).toThrow();
    expect(() => mail({ to: "a@x.test, b@x.test" })).toThrow();
  });
});

it("the body reads back as it was written", () => {
  const body = "Bonjour Tom,\n\n" + "La facture est échue. ".repeat(20);
  const raw = mail({ body });
  const text = Buffer.from(
    raw.slice(raw.indexOf("\r\n\r\n") + 4).replace(/\r\n/g, ""),
    "base64"
  ).toString("utf8");
  expect(text).toBe(body.replace(/\n/g, "\r\n"));
});

it("one plain address, nothing else", () => {
  expect(isMailAddress("tom.arbel+x@mail.example.test")).toBe(true);
  for (const bad of ["Tom <tom@x.test>", "tom", "tom@x", "a@x.test,b@x.test"])
    expect(isMailAddress(bad), bad).toBe(false);
});
