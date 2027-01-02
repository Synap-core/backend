// @vitest-environment node
/**
 * The console's half of `files.media`: it fetches as the person, and the
 * frame gets bytes, never an address.
 */
import { describe, expect, it, vi } from "vitest";
import { FILE_MEDIA_FRAME_MAX_BYTES } from "@synap-core/types/cell-bridge";
import { frameMediaFile } from "./frame-media";

const POD = "https://pod.example";
const SIGNED = `${POD}/synap-storage/a.mp4?sig=secret`;
const row = { id: "f 1", mimeType: "video/mp4", size: 3 };

function pod(file: () => Response, sign: () => Response = signed) {
  return vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
    String(url) === SIGNED ? file() : sign()
  );
}
const signed = () =>
  Response.json({ url: SIGNED, expiresAt: null, mimeType: "video/mp4" });
const bytes = () => new Response(new Uint8Array([1, 2, 3]));

describe("frameMediaFile", () => {
  it("signs as the person, then sends no cookie to the signed address", async () => {
    const fetchImpl = pod(bytes);
    const answer = await frameMediaFile(row, POD, fetchImpl as typeof fetch);
    expect(fetchImpl.mock.calls.map(([u]) => String(u))).toEqual([
      `${POD}/api/files/f%201/url`,
      SIGNED,
    ]);
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      credentials: "omit",
      cache: "no-store",
    });
    expect(answer).toMatchObject(row);
    expect(answer.blob.size).toBe(3);
    expect(JSON.stringify(answer)).not.toContain("secret");
  });

  it("stops before the download of a file past the cap, whatever size was stored", async () => {
    const blob = vi.fn();
    const big = () =>
      ({
        ok: true,
        headers: new Headers({
          "content-length": String(FILE_MEDIA_FRAME_MAX_BYTES + 1),
        }),
        body: null,
        blob,
      }) as unknown as Response;
    await expect(
      frameMediaFile(row, POD, pod(big) as typeof fetch)
    ).rejects.toThrow(/too large/);
    expect(blob).not.toHaveBeenCalled();
  });

  it("stops a download that passes the cap with no length said", async () => {
    const chunk = new Uint8Array(64 * 1024 * 1024);
    let sent = 0;
    let stopped = false;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            sent += 1;
            c.enqueue(chunk);
          },
          cancel() {
            stopped = true;
          },
        })
      );
    await expect(
      frameMediaFile(row, POD, pod(endless) as typeof fetch)
    ).rejects.toThrow(/too large/);
    expect(stopped).toBe(true);
    expect(sent).toBeLessThan(7);
  });

  it("fetches two at a time, and a failed one gives its place back", async () => {
    let open = 0;
    let most = 0;
    const slow = vi.fn(async (url: string | URL | Request) => {
      if (String(url) !== SIGNED) return signed();
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 5));
      open -= 1;
      return slow.mock.calls.length % 3
        ? bytes()
        : new Response("", { status: 500 });
    });
    const all = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        frameMediaFile(row, POD, slow as typeof fetch)
      )
    );
    expect(all).toHaveLength(6);
    expect(most).toBe(2);
    await expect(
      frameMediaFile(row, POD, pod(bytes) as typeof fetch)
    ).resolves.toMatchObject(row);
  });

  it("frees its place when the pod never answers, and a turn come too late fetches nothing", async () => {
    const silent = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_ok, no) =>
          init?.signal?.addEventListener("abort", () => no(init.signal?.reason))
        )
    );
    const all = await Promise.allSettled(
      // The last two stop waiting while the first two still hold their places.
      [300, 300, 30, 30].map((wait) =>
        frameMediaFile(row, POD, silent as typeof fetch, wait)
      )
    );
    expect(all.map((a) => a.status)).toEqual(Array(4).fill("rejected"));
    // The two in turn asked; the two that waited never did.
    expect(silent).toHaveBeenCalledTimes(2);
    await expect(
      frameMediaFile(row, POD, pod(bytes) as typeof fetch)
    ).resolves.toMatchObject(row);
  });

  it("throws on a refused signing, a failed download and no pod", async () => {
    const refused = () => new Response("no", { status: 403 });
    const fetchImpl = pod(bytes, refused);
    await expect(
      frameMediaFile(row, POD, fetchImpl as typeof fetch)
    ).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await expect(
      frameMediaFile(row, POD, pod(refused) as typeof fetch)
    ).rejects.toThrow(/could not be loaded/);
    await expect(frameMediaFile(row, null)).rejects.toThrow();
  });
});
