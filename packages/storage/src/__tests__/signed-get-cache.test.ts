/**
 * A signed GET is cacheable by the browser (finding 51a42f24): every sign of
 * the same object within one window is the SAME URL, and it serves
 * `Cache-Control: private, max-age=…` — without ever living longer than a URL
 * signed "now" for the same lifetime.
 *
 * Driven through the REAL presigner (signing is local, no network) for each S3
 * signer the package exports.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { MinIOStorageProvider } from "../minio-provider.js";
import { R2StorageProvider } from "../r2-provider.js";
import { R2Storage } from "../r2.js";
import { signedGetWindow } from "../signed-get.js";

const creds = { accessKeyId: "k", secretAccessKey: "s", bucketName: "b" };

function minio(): MinIOStorageProvider {
  const p = new MinIOStorageProvider({
    ...creds,
    endpoint: "http://minio:9000",
    publicUrl: "https://pod.example.com",
  });
  // Skip the HeadBucket round-trip — signing never talks to MinIO.
  (p as unknown as { bucketInitialized: boolean }).bucketInitialized = true;
  return p;
}

type Sign = (key: string, expiresIn: number) => Promise<string>;
const signers: Array<[string, Sign]> = [
  [
    "MinIOStorageProvider",
    (key, ttl) => minio().getSignedUrl(key, ttl, { contentType: "image/png" }),
  ],
  [
    "R2StorageProvider",
    (key, ttl) =>
      new R2StorageProvider({ ...creds, accountId: "a" }).getSignedUrl(
        key,
        ttl,
        { contentType: "image/png" }
      ),
  ],
  [
    "R2Storage (legacy)",
    (key, ttl) =>
      new R2Storage({ ...creds, accountId: "a" }).getSignedUrl(key, ttl, {
        contentType: "image/png",
      }),
  ],
];

/** When a SigV4 URL stops working: X-Amz-Date + X-Amz-Expires. */
function urlExpiry(raw: string): number {
  const u = new URL(raw);
  const d = u.searchParams.get("X-Amz-Date")!; // 20261205T101500Z
  const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`;
  return Date.parse(iso) + Number(u.searchParams.get("X-Amz-Expires")) * 1000;
}

const KEY = "files/ws/uploads/u/x/photo.png";
// 10:00:00Z is a window start for every window length used here.
const T0 = Date.parse("2026-12-05T10:00:00.000Z");

afterEach(() => {
  vi.useRealTimers();
});

async function signAt(sign: Sign, at: number, ttl = 3600): Promise<string> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  try {
    return await sign(KEY, ttl);
  } finally {
    vi.useRealTimers();
  }
}

describe("signed GET → the same URL within a window, cacheable", () => {
  it.each(signers)(
    "%s: two views 14 min apart get the identical URL",
    async (_n, sign) => {
      const first = await signAt(sign, T0 + 7_000);
      const second = await signAt(sign, T0 + 14 * 60_000 + 59_000);
      expect(new URL(first).searchParams.get("X-Amz-Signature")).toBeTruthy();
      expect(second).toBe(first);
    }
  );

  it.each(signers)("%s: the next window is a new URL", async (_n, sign) => {
    const first = await signAt(sign, T0 + 7_000);
    const next = await signAt(sign, T0 + 15 * 60_000 + 1_000);
    expect(next).not.toBe(first);
  });

  it.each(signers)(
    "%s: serves Cache-Control private, max-age within the URL's life",
    async (_n, sign) => {
      const url = new URL(await signAt(sign, T0 + 7_000));
      expect(url.searchParams.get("response-cache-control")).toBe(
        "private, max-age=2700"
      );
    }
  );

  it.each(signers)(
    "%s: never lives longer than a URL signed now, keeps at least 3/4 of it",
    async (_n, sign) => {
      for (const [ttl, offset] of [
        [3600, 0],
        [3600, 14 * 60_000 + 59_999],
        [900, 224_999],
        [21600, 899_999],
        [60, 14_999],
      ] as const) {
        const now = T0 + offset;
        const expiry = urlExpiry(await signAt(sign, now, ttl));
        expect(expiry).toBeLessThanOrEqual(now + ttl * 1000);
        expect(expiry).toBeGreaterThan(now + ttl * 750 - 1000);
      }
    }
  );
});

describe("signedGetWindow", () => {
  it("max-age never outlives the URL, at any sign in the window", () => {
    for (const ttl of [3, 60, 900, 3600, 21600]) {
      const w = signedGetWindow(ttl, new Date(T0));
      const windowMs = Math.max(Math.min(900, Math.floor(ttl / 4)), 1) * 1000;
      const lastSign = T0 + windowMs - 1;
      expect(T0 + w.maxAgeSeconds * 1000, `ttl ${ttl}`).toBeLessThanOrEqual(
        w.expiresAt.getTime() - (lastSign - T0)
      );
      expect(signedGetWindow(ttl, new Date(lastSign)).expiresAt).toEqual(
        w.expiresAt
      );
    }
  });

  it("is what the URL doors report as expiresAt (the URL's own expiry)", async () => {
    const now = T0 + 123_456;
    const url = await signAt(signers[0]![1], now, 3600);
    expect(urlExpiry(url)).toBe(
      signedGetWindow(3600, new Date(now)).expiresAt.getTime()
    );
  });
});
