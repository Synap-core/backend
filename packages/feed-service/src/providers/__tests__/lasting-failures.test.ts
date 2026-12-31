/**
 * Which failed fetches stop a source for good: gone, refused credentials, not
 * a feed, settings that cannot be read. Everything else is tried again.
 *
 * NEGATIVE CONTROL: throw a plain `Error` in `sourceAnswerError` and the
 * lasting statuses fail.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const guarded = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return { answer: (): Response => new Response("") };
});
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async () => guarded.answer(),
}));

import { CPRelayProvider } from "../CPRelayProvider.js";
import { HTTPAPIProvider } from "../HTTPAPIProvider.js";
import {
  isLastingFetchFailure,
  type ISourceProvider,
} from "../ISourceProvider.js";
import { RSSDirectProvider } from "../RSSDirectProvider.js";

const PROVIDERS: Array<[string, ISourceProvider, Record<string, unknown>]> = [
  ["rss-direct", new RSSDirectProvider(), { url: "https://a.test/feed" }],
  ["http-api", new HTTPAPIProvider(), { endpoint: "https://a.test/api" }],
  [
    "cp-relay",
    new CPRelayProvider(),
    {
      relayUrl: "https://cp.test",
      relayKey: "key",
      upstreamType: "hn",
      upstreamConfig: {},
    },
  ],
];

async function failure(
  provider: ISourceProvider,
  config: Record<string, unknown>,
  answer: () => Response
): Promise<unknown> {
  guarded.answer = answer;
  vi.stubGlobal("fetch", async () => answer());
  return provider.fetch(config, {}).then(
    () => {
      throw new Error("the fetch did not fail");
    },
    (err: unknown) => err
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(PROVIDERS)("%s", (_name, provider, config) => {
  it.each([401, 403, 404, 410])("%i lasts", async (status) => {
    const err = await failure(
      provider,
      config,
      () => new Response("", { status })
    );
    expect(String(err)).toContain(String(status));
    expect(isLastingFetchFailure(err)).toBe(true);
  });

  it.each([429, 500, 502, 503])("%i does not", async (status) => {
    const err = await failure(
      provider,
      config,
      () => new Response("", { status })
    );
    expect(String(err)).toContain(String(status));
    expect(isLastingFetchFailure(err)).toBe(false);
  });
});

describe("what else lasts", () => {
  it("an address that is not a feed", async () => {
    const [, rss, config] = PROVIDERS[0]!;
    const err = await failure(rss, config, () => new Response("<html></html>"));
    expect(isLastingFetchFailure(err)).toBe(true);
  });

  it("settings the provider cannot read", async () => {
    const err = await failure(PROVIDERS[0]![1], {}, () => new Response(""));
    expect(isLastingFetchFailure(err)).toBe(true);
  });

  it("not a network failure or a timeout", () => {
    expect(isLastingFetchFailure(new TypeError("fetch failed"))).toBe(false);
    expect(
      isLastingFetchFailure(new DOMException("timed out", "TimeoutError"))
    ).toBe(false);
  });
});
