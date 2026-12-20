/**
 * "Ends <date> if nobody decides" (`requestEndsLine`, `./card.ts`): a waiting
 * request's end, in the reader's language, beside `askClosedLine`. Review
 * 8a3cf0d7: the end a request's fate carries was told nowhere it is shown.
 */
import { describe, expect, it } from "vitest";
import * as card from "./card.js";

type EndsLine = (
  endsAt: string | null | undefined,
  opts?: { locale?: "en" | "fr"; timeZone?: string | null }
) => string | null;

/** Read off the module, so this file loads even where the line is missing. */
const requestEndsLine = (card as unknown as { requestEndsLine?: EndsLine })
  .requestEndsLine;

const END = "2026-12-29T10:00:00.000Z";

describe("requestEndsLine", () => {
  it("says the end, in the reader's language", () => {
    expect(requestEndsLine).toBeTypeOf("function");
    expect(requestEndsLine!(END, { locale: "en", timeZone: "UTC" })).toBe(
      "Ends Dec 29 if nobody decides"
    );
    expect(requestEndsLine!(END, { locale: "fr", timeZone: "UTC" })).toBe(
      "Se termine le 29 déc. si personne ne décide"
    );
  });

  it("says nothing when it does not end, or the time is unreadable", () => {
    expect(requestEndsLine).toBeTypeOf("function");
    expect(requestEndsLine!(null)).toBeNull();
    expect(requestEndsLine!(undefined)).toBeNull();
    expect(requestEndsLine!("not a date")).toBeNull();
  });
});
