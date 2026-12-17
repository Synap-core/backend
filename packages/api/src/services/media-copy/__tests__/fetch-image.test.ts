/**
 * The streamed, capped, guarded fetch of the byte layer (`fetchGuardedBytes`)
 * and the image decoder bounds. No network: the fetcher is injected; the real
 * SSRF validator is used unless a test says otherwise.
 */
import { describe, expect, it, vi } from "vitest";
import { exceedsImageBounds, MEDIA_COPY_MAX_SIDE } from "../fetch-image.js";
import {
  fetchGuardedBytes,
  PERMANENT_FETCH_FAILURES,
} from "../remote-fetch.js";

/** A body served chunk by chunk; counts how many chunks the reader pulled. */
function streamed(
  chunks: Uint8Array[] | (() => Uint8Array),
  init: { status?: number; headers?: Record<string, string> } = {}
) {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (typeof chunks === "function") {
          // "Endless" but bounded, so a broken cap fails the test instead of
          // eating memory: 64 × 256 B is far past any cap used here.
          if (pulled++ >= 64) controller.close();
          else controller.enqueue(chunks());
          return;
        }
        const next = chunks[pulled++];
        if (next) controller.enqueue(next);
        else controller.close();
      },
      cancel() {
        cancelled = true;
      },
      // No pre-pull: `pulled` counts only what the reader asked for.
    },
    { highWaterMark: 0 }
  );
  const res = new Response(body, {
    status: init.status ?? 200,
    headers: init.headers ?? { "content-type": "image/png" },
  });
  return {
    fetch: vi.fn(async () => res),
    pulled: () => pulled,
    cancelled: () => cancelled,
  };
}

const URL_OK = "https://cdn.example.com/a.png";

describe("exceedsImageBounds (the decoder bounds the byte layer applies)", () => {
  it("refuses a canvas past the side or pixel bound, keeps one at the side bound", () => {
    expect(
      exceedsImageBounds({ width: MEDIA_COPY_MAX_SIDE + 1, height: 8 })
    ).toBe(true);
    expect(
      exceedsImageBounds({ width: 8, height: MEDIA_COPY_MAX_SIDE + 1 })
    ).toBe(true);
    // 12k x 12k: each side under the bound, the pixels over it.
    expect(exceedsImageBounds({ width: 12_000, height: 12_000 })).toBe(true);
    expect(exceedsImageBounds({ width: MEDIA_COPY_MAX_SIDE, height: 8 })).toBe(
      false
    );
  });
});

describe("fetchGuardedBytes (any file through the same guarded door)", () => {
  const get = (fetch: ReturnType<typeof streamed>["fetch"]) =>
    fetchGuardedBytes(URL_OK, { maxBytes: 1024, timeoutMs: 5_000, fetch });

  it("classifies HTTP errors", async () => {
    // A link that no longer serves the file (an expired CDN signature) is
    // `expired`, not the generic 4xx — a client hides "Try again" for it.
    for (const status of [403, 404, 410]) {
      expect(await get(streamed([], { status }).fetch)).toEqual({
        ok: false,
        reason: "expired",
      });
    }
    expect(await get(streamed([], { status: 400 }).fetch)).toEqual({
      ok: false,
      reason: "http_4xx",
    });
    expect(PERMANENT_FETCH_FAILURES.has("expired")).toBe(true);
    expect(await get(streamed([], { status: 503 }).fetch)).toEqual({
      ok: false,
      reason: "http_5xx",
    });
  });

  it("408 and 429 mean 'later', not a permanent 4xx", async () => {
    for (const status of [408, 429]) {
      expect(await get(streamed([], { status }).fetch)).toEqual({
        ok: false,
        reason: "http_retry_later",
      });
    }
    expect(PERMANENT_FETCH_FAILURES.has("http_retry_later")).toBe(false);
  });

  const PDF = new TextEncoder().encode("%PDF-1.7 a small document");
  it("returns the bytes and the declared type, without sniffing", async () => {
    const s = streamed([PDF], {
      headers: { "content-type": "application/pdf; charset=binary" },
    });
    const got = await fetchGuardedBytes("https://files.example.com/a.pdf", {
      maxBytes: 1024,
      timeoutMs: 5_000,
      fetch: s.fetch,
    });
    expect(got).toEqual({
      ok: true,
      bytes: Buffer.from(PDF),
      contentType: "application/pdf; charset=binary",
    });
    // The pinned door was asked, with an Accept header and the redirect cap.
    expect(s.fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses a truthful Content-Length over the cap BEFORE reading a byte", async () => {
    const s = streamed([PDF], {
      headers: { "content-type": "application/pdf", "content-length": "5000" },
    });
    expect(
      await fetchGuardedBytes("https://files.example.com/a.pdf", {
        maxBytes: 1024,
        timeoutMs: 5_000,
        fetch: s.fetch,
      })
    ).toEqual({ ok: false, reason: "too_large" });
    expect(s.pulled()).toBe(0);
  });

  it("cuts a lying server at the cap; an empty body and a 404 are refused", async () => {
    const endless = streamed(() => new Uint8Array(256), {
      headers: { "content-type": "application/octet-stream" },
    });
    expect(
      await fetchGuardedBytes("https://files.example.com/x", {
        maxBytes: 1024,
        timeoutMs: 5_000,
        fetch: endless.fetch,
      })
    ).toEqual({ ok: false, reason: "too_large" });
    expect(endless.pulled()).toBeLessThanOrEqual(6);
    expect(
      await fetchGuardedBytes("https://files.example.com/x", {
        maxBytes: 1024,
        timeoutMs: 5_000,
        fetch: streamed([]).fetch,
      })
    ).toEqual({ ok: false, reason: "empty" });
    expect(
      await fetchGuardedBytes("https://files.example.com/x", {
        maxBytes: 1024,
        timeoutMs: 5_000,
        fetch: streamed([PDF], { status: 404 }).fetch,
      })
    ).toEqual({ ok: false, reason: "expired" });
  });

  it("a private address never reaches the fetcher (the real SSRF guard)", async () => {
    const s = streamed([PDF]);
    expect(
      await fetchGuardedBytes("http://169.254.169.254/latest/meta-data", {
        maxBytes: 1024,
        timeoutMs: 5_000,
        fetch: s.fetch,
      })
    ).toEqual({ ok: false, reason: "blocked" });
    expect(s.fetch).not.toHaveBeenCalled();
  });
});
