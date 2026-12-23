/**
 * The global `requestSizeLimit` must let dictation audio reach its route.
 *
 * `/api/media/transcribe` accepts up to 25MB of audio and owns a tighter,
 * named refusal (`413 { code: "audio_too_large" }`). Mounted behind the
 * global 10MB default, every clip between 10MB and 25MB was refused FIRST by
 * this middleware with an un-coded 413 — the route's cap was unreachable.
 *
 * Driven through the real middleware with a declared Content-Length (the only
 * thing it reads). Negative control: drop the `/api/media/transcribe` clause
 * from `isBulkMedia` in `security.ts` — the 20MB case goes RED. Verified when
 * this was written.
 *
 * NOT covered: the route's own ceiling (see `media-transcribe.test.ts` in
 * packages/api), and a body sent without Content-Length (this middleware does
 * not see those at all).
 */

import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";

// Same prime-then-import shape as `security.calendar-feed-ceiling.test.ts`:
// `security.ts` pulls the config package, which needs a database URL to load.
let requestSizeLimit: (typeof import("./security.js"))["requestSizeLimit"];

const MB = 1024 * 1024;

function makeApp() {
  const app = new Hono();
  app.use("*", requestSizeLimit);
  app.post("*", (c) => c.text("reached"));
  return app;
}

function post(app: Hono, path: string, bytes: number) {
  return app.request(path, {
    method: "POST",
    headers: { "content-length": String(bytes) },
    body: "x",
  });
}

describe("requestSizeLimit — dictation audio reaches its route", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL ??=
      "postgresql://synap:test@localhost:5432/synap_test";
    ({ requestSizeLimit } = await import("./security.js"));
    // `security.ts` imports most of the API surface; under vitest that takes
    // ~10s — the default hook timeout, which skips every test silently.
  }, 120_000);

  it("a 20MB transcription upload passes the global ceiling", async () => {
    const res = await post(makeApp(), "/api/media/transcribe", 20 * MB);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("reached");
  });

  it("the same size elsewhere is still refused at 10MB (non-vacuity)", async () => {
    const res = await post(makeApp(), "/api/files/upload", 20 * MB);
    expect(res.status).toBe(413);
  });

  it("the Hub dictation door gets it at both mounts, its exact route only", async () => {
    for (const path of [
      "/api/hub/media/transcribe",
      "/api/hub-protocol/media/transcribe/",
    ]) {
      expect((await post(makeApp(), path, 20 * MB)).status, path).toBe(200);
    }
    const other = "/self-service/api/hub/media/transcribe";
    expect((await post(makeApp(), other, 20 * MB)).status).toBe(413);
  });

  it("the exemption is still bounded", async () => {
    const res = await post(makeApp(), "/api/media/transcribe", 40 * MB);
    expect(res.status).toBe(413);
  });
});

describe("requestSizeLimit — a corpus import gets the budget its schema declares", () => {
  // `POST /api/hub/import/enqueue-corpus` validates 48MB of text
  // (AnalyzeLargeImportSchema). Behind the 10MB default every corpus over a
  // fifth of that budget was refused here with a 413 first (a founder's
  // Obsidian vault). Negative control: drop the `isCorpusImport` clause.
  beforeAll(async () => {
    process.env.DATABASE_URL ??=
      "postgresql://synap:test@localhost:5432/synap_test";
    ({ requestSizeLimit } = await import("./security.js"));
  }, 120_000);

  it("a 40MB corpus reaches the route", async () => {
    const res = await post(
      makeApp(),
      "/api/hub/import/enqueue-corpus",
      40 * MB
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("reached");
  });

  it("above 48MB it is still refused, with the corpus limit named", async () => {
    const res = await post(
      makeApp(),
      "/api/hub/import/enqueue-corpus",
      48 * MB + 1
    );
    expect(res.status).toBe(413);
    expect(((await res.json()) as { message: string }).message).toBe(
      "Request body must be less than 48MB"
    );
  });

  it("the second Hub mount gets the same budget, and a trailing slash too", async () => {
    for (const path of [
      "/api/hub-protocol/import/enqueue-corpus",
      "/api/hub/import/enqueue-corpus/",
    ]) {
      const res = await post(makeApp(), path, 40 * MB);
      expect(res.status, path).toBe(200);
    }
  });

  it("a path that only CONTAINS the route (an auth proxy) stays at 10MB", async () => {
    for (const path of [
      "/.ory/kratos/public/import/enqueue-corpus",
      "/self-service/import/enqueue-corpus",
      "/api/hub/import/enqueue-corpus/extra",
    ]) {
      const res = await post(makeApp(), path, 20 * MB);
      expect(res.status, path).toBe(413);
    }
  });

  it("the per-file analyze route keeps the 10MB default (non-vacuity)", async () => {
    const res = await post(makeApp(), "/api/hub/import/analyze", 20 * MB);
    expect(res.status).toBe(413);
  });
});

describe("requestSizeLimit — the store-unit budget is its exact route only", () => {
  // `POST /import/store-unit` (entity + source file, 32MB) at both Hub
  // mounts. It used to match `path.includes("/import/store-unit")`, which
  // gave the unauthenticated auth proxies the 32MB budget too. Negative
  // control: restore the substring match — the proxy case goes RED.
  beforeAll(async () => {
    process.env.DATABASE_URL ??=
      "postgresql://synap:test@localhost:5432/synap_test";
    ({ requestSizeLimit } = await import("./security.js"));
  }, 120_000);

  it("a 20MB unit reaches the route at both Hub mounts, trailing slash too", async () => {
    for (const path of [
      "/api/hub/import/store-unit",
      "/api/hub-protocol/import/store-unit",
      "/api/hub/import/store-unit/",
    ]) {
      const res = await post(makeApp(), path, 20 * MB);
      expect(res.status, path).toBe(200);
    }
  });

  it("above 32MB it is still refused", async () => {
    const res = await post(makeApp(), "/api/hub/import/store-unit", 33 * MB);
    expect(res.status).toBe(413);
  });

  it("a path that only CONTAINS the route (an auth proxy) stays at 10MB", async () => {
    for (const path of [
      "/.ory/kratos/public/import/store-unit",
      "/self-service/import/store-unit",
      "/api/hub/import/store-unit/extra",
    ]) {
      const res = await post(makeApp(), path, 20 * MB);
      expect(res.status, path).toBe(413);
    }
  });
});

describe("requestSizeLimit — the source-file budget is its exact route only", () => {
  // `POST /entities/:entityId/source-file` (32MB) at both Hub mounts. It used
  // to also match any path ENDING in `/source-file`. Negative control: restore
  // the suffix match — the proxy case goes RED.
  beforeAll(async () => {
    process.env.DATABASE_URL ??=
      "postgresql://synap:test@localhost:5432/synap_test";
    ({ requestSizeLimit } = await import("./security.js"));
  }, 120_000);

  it("a 20MB source file reaches the route at both Hub mounts, trailing slash too", async () => {
    for (const path of [
      "/api/hub/entities/e1/source-file",
      "/api/hub-protocol/entities/e1/source-file",
      "/api/hub/entities/e1/source-file/",
    ]) {
      const res = await post(makeApp(), path, 20 * MB);
      expect(res.status, path).toBe(200);
    }
  });

  it("a path that only ENDS with the route (an auth proxy) stays at 10MB", async () => {
    for (const path of [
      "/.ory/kratos/public/source-file",
      "/self-service/entities/e1/source-file",
      "/api/hub/entities/e1/source-file/extra",
    ]) {
      const res = await post(makeApp(), path, 20 * MB);
      expect(res.status, path).toBe(413);
    }
  });
});
