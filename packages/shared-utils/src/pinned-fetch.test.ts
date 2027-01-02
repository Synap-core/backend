import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { safePublicFetch, type AddressResolver } from "./pinned-fetch.js";
import { isPublicAddress } from "./validate-url.js";

/**
 * DNS rebinding: a hostname that passes `validateExternalUrl` (no private
 * pattern in the NAME) but resolves to a private address must be refused —
 * on the first hop AND on a redirect hop — and the connection must go to the
 * address that was vetted, never a second resolution.
 *
 * The server below listens on 127.0.0.1. Hostnames like `img.test` do not
 * exist in real DNS, so a request that reaches the server proves the socket
 * used the PINNED address from the stubbed resolver.
 */

let server: http.Server;
let port = 0;
const seen: Array<{ host?: string; url?: string }> = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push({ host: req.headers.host, url: req.url });
    if (req.url === "/echo") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            method: req.method,
            contentLength: req.headers["content-length"] ?? null,
            transferEncoding: req.headers["transfer-encoding"] ?? null,
            body: Buffer.concat(chunks).toString(),
          })
        );
      });
      return;
    }
    const encoded = /^\/encoded\/(gzip|deflate|br|cut)$/.exec(req.url ?? "");
    if (encoded) {
      const json = JSON.stringify({ asked: req.headers["accept-encoding"] });
      const kind = encoded[1]!;
      const bytes =
        kind === "br"
          ? brotliCompressSync(json)
          : kind === "deflate"
            ? deflateSync(json)
            : gzipSync(json);
      res.writeHead(200, {
        "content-encoding": kind === "cut" ? "gzip" : kind,
      });
      res.end(kind === "cut" ? bytes.subarray(0, 15) : bytes);
      return;
    }
    if (req.url === "/redirect-internal") {
      res.writeHead(302, {
        location: `http://internal.test:${port}/secret`,
      });
      res.end();
      return;
    }
    if (req.url === "/redirect-ok") {
      res.writeHead(302, { location: `/final` });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "image/png", "x-hop": req.url ?? "" });
    res.end("PNGBYTES");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const table =
  (map: Record<string, string[]>): AddressResolver =>
  async (host) =>
    (map[host] ?? []).map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));

/** Treat only the test server's loopback as "public" for the positive cases. */
const loopbackIsTheInternet = (a: string) => a === "127.0.0.1";
/** The test server listens on an ephemeral port, never 80/443. */
const anyPort = { allowedPorts: "any" as const };

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.5",
    "192.168.1.1",
    "169.254.169.254",
    "169.254.170.2",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:a9fe:a9fe",
    "64:ff9b::10.0.0.1",
    "2002:a9fe:a9fe::1", // 6to4 of 169.254.169.254
    "::a9fe:a9fe", // IPv4-compatible 169.254.169.254
    "64:ff9b:1::a00:5", // local-use NAT64
  ])("refuses %s", (ip) => expect(isPublicAddress(ip)).toBe(false));

  it.each(["93.184.216.34", "8.8.8.8", "2606:2800:220:1:248:1893:25c8:1946"])(
    "accepts %s",
    (ip) => expect(isPublicAddress(ip)).toBe(true)
  );

  it("refuses a non-address", () =>
    expect(isPublicAddress("evil")).toBe(false));
});

describe("safePublicFetch — DNS rebinding", () => {
  it("refuses a public-looking name that resolves to a private address", async () => {
    const before = seen.length;
    await expect(
      safePublicFetch(`http://rebind.test:${port}/x`, {}, 0, {
        resolve: table({ "rebind.test": ["127.0.0.1"] }),
        ...anyPort,
      })
    ).rejects.toThrow(/^Blocked outbound request: .*private or reserved/);
    expect(seen.length).toBe(before); // never connected
  });

  it("refuses when ANY of the resolved addresses is private", async () => {
    await expect(
      safePublicFetch(`http://mixed.test:${port}/x`, {}, 0, {
        resolve: table({ "mixed.test": ["93.184.216.34", "10.0.0.5"] }),
        ...anyPort,
      })
    ).rejects.toThrow(/Blocked outbound request/);
  });

  it("connects to the PINNED address (the name does not exist in real DNS)", async () => {
    const res = await safePublicFetch(`http://img.test:${port}/a.png`, {}, 0, {
      resolve: table({ "img.test": ["127.0.0.1"] }),
      isAllowedAddress: loopbackIsTheInternet,
      ...anyPort,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(await res.text()).toBe("PNGBYTES");
    expect(seen.at(-1)).toEqual({ host: `img.test:${port}`, url: "/a.png" });
  });

  it("re-vets every redirect hop: a hop to a private address is refused", async () => {
    const before = seen.length;
    await expect(
      safePublicFetch(`http://img.test:${port}/redirect-internal`, {}, 3, {
        resolve: table({
          "img.test": ["127.0.0.1"],
          "internal.test": ["10.0.0.5"],
        }),
        isAllowedAddress: loopbackIsTheInternet,
        ...anyPort,
      })
    ).rejects.toThrow(/Blocked outbound request: .*10\.0\.0\.5/);
    expect(seen.slice(before).map((s) => s.url)).toEqual([
      "/redirect-internal",
    ]);
  });

  it("follows an allowed redirect within the hop budget, and refuses past it", async () => {
    const deps = {
      resolve: table({ "img.test": ["127.0.0.1"] }),
      isAllowedAddress: loopbackIsTheInternet,
      ...anyPort,
    };
    const res = await safePublicFetch(
      `http://img.test:${port}/redirect-ok`,
      {},
      1,
      deps
    );
    expect(res.headers.get("x-hop")).toBe("/final");
    await expect(
      safePublicFetch(`http://img.test:${port}/redirect-ok`, {}, 0, deps)
    ).rejects.toThrow(/too many redirects/);
  });

  it("still applies the hostname guard first", async () => {
    await expect(
      safePublicFetch("http://localhost/", {}, 0, {
        resolve: table({ localhost: ["93.184.216.34"] }),
      })
    ).rejects.toThrow(/Blocked outbound request/);
  });
});

describe("safePublicFetch — ports and abort", () => {
  it("refuses a non-web port by default, before resolving anything", async () => {
    let resolved = false;
    await expect(
      safePublicFetch("http://img.test:6379/x", {}, 0, {
        resolve: async () => {
          resolved = true;
          return [{ address: "93.184.216.34", family: 4 }];
        },
      })
    ).rejects.toThrow(/Blocked outbound request: port 6379/);
    expect(resolved).toBe(false);
  });

  it("httpsOnly refuses an http URL before resolving anything; off by default", async () => {
    let resolved = false;
    const resolve: AddressResolver = async () => {
      resolved = true;
      return [{ address: "127.0.0.1", family: 4 }];
    };
    await expect(
      safePublicFetch(`http://img.test:${port}/x`, {}, 0, {
        resolve,
        isAllowedAddress: () => true,
        allowedPorts: "any",
        httpsOnly: true,
      })
    ).rejects.toThrow(/only https URLs are allowed/);
    expect(resolved).toBe(false);
    // Without the flag the same request goes through (the default is unchanged).
    const res = await safePublicFetch(`http://img.test:${port}/x`, {}, 0, {
      resolve,
      isAllowedAddress: () => true,
      allowedPorts: "any",
    });
    expect(res.status).toBe(200);
  });

  it("isAllowedHost refuses an unlisted host and a redirect leaving the list, before resolving it", async () => {
    const resolvedHosts: string[] = [];
    const deps = {
      resolve: (async (host: string) => {
        resolvedHosts.push(host);
        return [{ address: "127.0.0.1", family: 4 as const }];
      }) as AddressResolver,
      isAllowedAddress: () => true,
      allowedPorts: "any" as const,
      isAllowedHost: (host: string) => host === "img.test",
    };
    await expect(
      safePublicFetch(`http://other.test:${port}/x`, {}, 0, deps)
    ).rejects.toThrow(/'other\.test' is not an allowed host/);
    expect(resolvedHosts).toEqual([]);
    // /redirect-internal points at internal.test: off the list, refused at
    // the hop, never resolved.
    await expect(
      safePublicFetch(`http://img.test:${port}/redirect-internal`, {}, 3, deps)
    ).rejects.toThrow(
      /a redirect went to 'internal\.test', which is not an allowed host/
    );
    expect(resolvedHosts).toEqual(["img.test"]);
    // A redirect that stays on the host is followed.
    const res = await safePublicFetch(
      `http://img.test:${port}/redirect-ok`,
      {},
      3,
      deps
    );
    expect(res.status).toBe(200);
  });

  it("an abort cuts a hanging DNS resolution short", async () => {
    const ctl = new AbortController();
    const pending = safePublicFetch(
      "https://slow.test/x",
      { signal: ctl.signal },
      0,
      {
        resolve: () => new Promise(() => {}),
      }
    );
    ctl.abort(new Error("timeout"));
    await expect(pending).rejects.toThrow(/timeout/);
  });
});

/**
 * Request bodies: every outbound door that POSTs (automation webhook + fetch
 * nodes, webhook subscriptions, vault tools, session sign-in, the skill
 * sandbox) sends through this door, so a body must arrive, and a streamed one
 * (multipart file parts read from storage) must arrive chunked, whole.
 */
describe("safePublicFetch — a server that compresses anyway", () => {
  const get = (path: string, method = "GET") =>
    safePublicFetch(
      `http://img.test:${port}${path}`,
      { method, headers: { "Accept-Encoding": "zstd" } },
      0,
      {
        resolve: table({ "img.test": ["127.0.0.1"] }),
        isAllowedAddress: loopbackIsTheInternet,
        ...anyPort,
      }
    );

  it.each(["gzip", "deflate", "br"])(
    "%s: asks for identity, and hands back the content",
    async (kind) => {
      const res = await get(`/encoded/${kind}`);
      expect(res.headers.get("content-encoding")).toBeNull();
      expect(res.headers.get("content-length")).toBeNull();
      expect(await res.json()).toEqual({ asked: "identity" });
    }
  );

  it("a compressed body cut short is an error, never a shorter content", async () => {
    const res = await get("/encoded/cut");
    await expect(res.text()).rejects.toThrow();
  });
});

describe("safePublicFetch — request bodies", () => {
  const deps = {
    resolve: table({ "api.test": ["127.0.0.1"] }),
    isAllowedAddress: loopbackIsTheInternet,
    ...anyPort,
  };
  const echo = async (res: Response) =>
    (await res.json()) as {
      method: string;
      contentLength: string | null;
      transferEncoding: string | null;
      body: string;
    };

  it("sends a string body with its own Content-Length (a caller's is ignored)", async () => {
    const res = await safePublicFetch(
      `http://api.test:${port}/echo`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": "1" },
        body: '{"a":"é"}',
      },
      0,
      deps
    );
    expect(await echo(res)).toEqual({
      method: "POST",
      contentLength: String(Buffer.byteLength('{"a":"é"}')),
      transferEncoding: null,
      body: '{"a":"é"}',
    });
  });

  it("sends a byte body", async () => {
    const res = await safePublicFetch(
      `http://api.test:${port}/echo`,
      { method: "PUT", body: new TextEncoder().encode("bytes!") },
      0,
      deps
    );
    expect(await echo(res)).toMatchObject({
      contentLength: "6",
      body: "bytes!",
    });
  });

  it("streams an AsyncIterable body chunked, never with a Content-Length", async () => {
    async function* parts() {
      yield new TextEncoder().encode("--b\r\npart one\r\n");
      yield new TextEncoder().encode("--b\r\npart two\r\n--b--");
    }
    const res = await safePublicFetch(
      `http://api.test:${port}/echo`,
      {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=b" },
        body: parts(),
      },
      0,
      deps
    );
    expect(await echo(res)).toEqual({
      method: "POST",
      contentLength: null,
      transferEncoding: "chunked",
      body: "--b\r\npart one\r\n--b\r\npart two\r\n--b--",
    });
  });

  it("a streamed body that fails mid-way rejects with the source's own error", async () => {
    async function* broken() {
      yield new TextEncoder().encode("start");
      throw new Error("file gone mid-stream");
    }
    await expect(
      safePublicFetch(
        `http://api.test:${port}/echo`,
        { method: "POST", body: broken() },
        0,
        deps
      )
    ).rejects.toThrow(/file gone mid-stream/);
  });

  it("refuses a redirect answered to a streamed body (it cannot be sent twice)", async () => {
    async function* once() {
      yield new TextEncoder().encode("x");
    }
    await expect(
      safePublicFetch(
        `http://api.test:${port}/redirect-ok`,
        { method: "POST", body: once() },
        3,
        deps
      )
    ).rejects.toThrow(/Blocked outbound request: .*streamed request body/);
  });
});

describe("a refused hop is a TYPED error", () => {
  it("safePublicFetch throws BlockedOutboundError (message kept for logs)", async () => {
    const { BlockedOutboundError, isBlockedOutboundError } =
      await import("./validate-url.js");
    const { safePublicFetch } = await import("./pinned-fetch.js");
    for (const run of [
      () => safePublicFetch("http://127.0.0.1/x"),
      () => safePublicFetch("http://10.0.0.5/x"),
    ]) {
      const err = await run().then(
        () => null,
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(BlockedOutboundError);
      expect(isBlockedOutboundError(err)).toBe(true);
      expect((err as Error).message).toMatch(/^Blocked outbound request: /);
    }
    // A plain error with the same words is NOT a refusal: no sniffing.
    expect(
      isBlockedOutboundError(new Error("Blocked outbound request: x"))
    ).toBe(false);
  });
});
