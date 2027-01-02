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
    expect(fetchImpl.mock.calls.map(([u, i]) => [String(u), i])).toEqual([
      [`${POD}/api/files/f%201/url`, { credentials: "include" }],
      [SIGNED, { credentials: "omit" }],
    ]);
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
