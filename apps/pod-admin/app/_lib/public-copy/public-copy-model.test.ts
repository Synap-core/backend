/**
 * The public copy page's ONE read (`readPublicCopy`), against a recording
 * fetch: the exact door it asks, how it asks (no credentials, no referrer,
 * revalidated), and each answer as the page's state.
 *
 * Rows that rule something out:
 *   - 404 is `missing` and a 500 / a network failure / a malformed body is
 *     `failed`: a rule that folds a failed read into "missing" (the calm
 *     lie) fails the 500 row;
 *   - a 403 is `closed` ONLY with the pod's `public_doors_disabled` code: a
 *     rule keyed on the status alone reads any other 403 as closed;
 *   - credentials are omitted: a rule that sends cookies would make the
 *     copy depend on who reads it.
 */
import { describe, expect, it } from "vitest";
import {
  parsePublicCopy,
  publicCopyUrl,
  publishedDay,
  readPublicCopy,
} from "./public-copy-model";

const COPY = {
  resourceType: "entity",
  title: "Offer for Ana",
  properties: { price: 42, live: true, note: "hi" },
  body: { format: "markdown", content: "# Offer\n\nHello." },
  publishedOn: "2026-12-14",
};

function fetchOf(answer: {
  status: number;
  body?: unknown;
  throws?: boolean;
  badJson?: boolean;
}) {
  const calls: Array<{ input: string; init: RequestInit }> = [];
  const fetchImpl = async (input: string, init: RequestInit) => {
    calls.push({ input, init });
    if (answer.throws) throw new TypeError("Failed to fetch");
    return {
      status: answer.status,
      ok: answer.status >= 200 && answer.status < 300,
      json: async () => {
        if (answer.badJson) throw new SyntaxError("bad json");
        return answer.body;
      },
    };
  };
  return { calls, fetchImpl };
}

describe("readPublicCopy: one public read, each answer a state", () => {
  it("asks the pod's public door for the token, with no credentials and no referrer", async () => {
    const { calls, fetchImpl } = fetchOf({ status: 200, body: COPY });
    await readPublicCopy(fetchImpl, "https://pod.acme.io/", "a/b c");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toBe(
      "https://pod.acme.io/api/hub/public/shares/a%2Fb%20c"
    );
    expect(calls[0]!.init).toMatchObject({
      method: "GET",
      credentials: "omit",
      cache: "no-cache",
      referrerPolicy: "no-referrer",
    });
    expect(publicCopyUrl("https://pod.acme.io", "t")).toBe(
      "https://pod.acme.io/api/hub/public/shares/t"
    );
  });

  it("200: the copy, as drawn", async () => {
    const { fetchImpl } = fetchOf({ status: 200, body: COPY });
    expect(await readPublicCopy(fetchImpl, "https://p", "t")).toEqual({
      state: "ready",
      copy: {
        title: "Offer for Ana",
        publishedOn: "2026-12-14",
        properties: [
          ["price", 42],
          ["live", true],
          ["note", "hi"],
        ],
        body: { format: "markdown", content: "# Offer\n\nHello." },
      },
    });
  });

  it("a file with no body keeps what it is; an unknown word is dropped", () => {
    const bare = { ...COPY, body: null };
    expect(parsePublicCopy({ ...bare, file: "pdf" })).toMatchObject({
      body: null,
      file: "pdf",
    });
    expect(parsePublicCopy({ ...bare, file: "exe" })).not.toHaveProperty(
      "file"
    );
  });

  it("404 is the ONE missing state; a failure is never read as missing", async () => {
    const miss = fetchOf({ status: 404, body: { error: "Not found" } });
    expect(await readPublicCopy(miss.fetchImpl, "https://p", "t")).toEqual({
      state: "missing",
    });
    for (const answer of [
      { status: 500, body: { error: "Internal error" } },
      { status: 429, body: {} },
      { status: 0, throws: true },
      { status: 200, badJson: true },
      { status: 200, body: { ...COPY, publishedOn: "yesterday" } },
      { status: 200, body: { ...COPY, body: { format: "pdf", content: "" } } },
    ]) {
      const { fetchImpl } = fetchOf(answer);
      expect(
        await readPublicCopy(fetchImpl, "https://p", "t"),
        JSON.stringify(answer)
      ).toEqual({ state: "failed" });
    }
  });

  it("403 is `closed` only with the pod's public-doors code", async () => {
    const closed = fetchOf({
      status: 403,
      body: { error: "…", code: "public_doors_disabled" },
    });
    expect(await readPublicCopy(closed.fetchImpl, "https://p", "t")).toEqual({
      state: "closed",
    });
    const other = fetchOf({ status: 403, body: { error: "Forbidden" } });
    expect(await readPublicCopy(other.fetchImpl, "https://p", "t")).toEqual({
      state: "failed",
    });
  });
});

describe("parsePublicCopy", () => {
  it("keeps plain values only, and no title when the copy has none", () => {
    const copy = parsePublicCopy({
      ...COPY,
      title: "  ",
      properties: { a: "x", b: { nested: 1 }, c: Number.NaN, d: false },
      body: null,
    });
    expect(copy).toEqual({
      title: null,
      publishedOn: "2026-12-14",
      properties: [
        ["a", "x"],
        ["d", false],
      ],
      body: null,
    });
  });

  it("the publication day is a calendar day, never shifted by the reader's zone", () => {
    const day = publishedDay("2026-03-05");
    expect([day.getFullYear(), day.getMonth(), day.getDate()]).toEqual([
      2026, 2, 5,
    ]);
  });
});
