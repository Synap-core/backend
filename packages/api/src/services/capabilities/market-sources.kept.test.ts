/** A listed definition is fetched and checked once, then read again by digest. */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetched: 0, body: "" }));
vi.mock("@synap/jobs/workers/marketplace-source-fetch.js", () => ({
  fetchDefinitionBytes: async () => {
    h.fetched += 1;
    return { ok: true, bytes: Buffer.from(h.body) };
  },
}));

import {
  forgetVerifiedDefinitions,
  resolveListedDefinition,
} from "./market-sources.js";

const listed = (body: string) => ({
  slug: "acme-mail",
  version: "1.0.0",
  listing: {
    definitionUrl: "https://market.acme.test/mail.json",
    sha256: createHash("sha256").update(body).digest("hex"),
  } as never,
});

beforeEach(() => {
  h.fetched = 0;
  h.body = JSON.stringify({ key: "acme-mail" });
  forgetVerifiedDefinitions();
  vi.useRealTimers();
});

describe("a listed definition is kept for a short while", () => {
  it("many readings fetch it once, and none can change what the next reads", async () => {
    const entry = listed(h.body);
    const first = await resolveListedDefinition(entry);
    first.key = "changed by a reader";
    const second = await resolveListedDefinition(entry);
    expect(second).toEqual({ key: "acme-mail" });
    second.key = "changed again";
    expect(await resolveListedDefinition(entry)).toEqual({ key: "acme-mail" });
    expect(h.fetched).toBe(1);
  });

  it("another digest is another content", async () => {
    await resolveListedDefinition(listed(h.body));
    h.body = JSON.stringify({ key: "acme-mail", name: "v2" });
    expect(await resolveListedDefinition(listed(h.body))).toMatchObject({
      name: "v2",
    });
    expect(h.fetched).toBe(2);
  });

  it("content that fails its check is never kept", async () => {
    const entry = listed("something else");
    await expect(resolveListedDefinition(entry)).rejects.toThrow();
    await expect(resolveListedDefinition(entry)).rejects.toThrow();
    expect(h.fetched).toBe(2);
  });

  it("it is fetched again after a while", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const entry = listed(h.body);
    await resolveListedDefinition(entry);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await resolveListedDefinition(entry);
    expect(h.fetched).toBe(2);
  });
});
