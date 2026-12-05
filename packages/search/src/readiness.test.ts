import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { checkSearchReadiness, typesenseBaseUrl } from "./readiness.js";

// A real HTTP server standing in for Typesense: the readiness read goes
// through the real fetch and the real body parse, nothing hand-built.
let server: Server | null = null;
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

async function typesense(status: number, body: string): Promise<string> {
  server = createServer((req, res) => {
    if (req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(status, { "Content-Type": "application/json" }).end(body);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return String((server.address() as AddressInfo).port);
}

const env = (port: string) => ({
  TYPESENSE_API_KEY: "k",
  TYPESENSE_HOST: "127.0.0.1",
  TYPESENSE_PORT: port,
});

describe("checkSearchReadiness", () => {
  it("is ready when /health answers 200 {ok:true}", async () => {
    const port = await typesense(200, '{"ok":true}');
    expect((await checkSearchReadiness({ env: env(port) })).status).toBe(
      "ready"
    );
  });

  it("is not ready in the 1 Dec 2026 state: port open, 503 {ok:false}", async () => {
    const port = await typesense(503, '{"ok":false}');
    const r = await checkSearchReadiness({ env: env(port) });
    expect(r.status).toBe("not_ready");
    expect(r.error).toBe("Search is not ready");
    expect(r.cause).toContain("503");
  });

  it("is not ready on a 200 whose body is not ok:true", async () => {
    const port = await typesense(200, '{"ok":false}');
    expect((await checkSearchReadiness({ env: env(port) })).status).toBe(
      "not_ready"
    );
  });

  it("is not ready when nothing answers (a failed read is never unknown)", async () => {
    const port = await typesense(200, '{"ok":true}');
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    const r = await checkSearchReadiness({ env: env(port) });
    expect(r.status).toBe("not_ready");
    expect(r.error).toBe("Search did not answer");
  });

  it("is unknown only when the pod has no search engine configured", async () => {
    const r = await checkSearchReadiness({ env: {} });
    expect(r.status).toBe("unknown");
    expect(typesenseBaseUrl({})).toBeNull();
  });
});
