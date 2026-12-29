/** The pod's browser as a PDF engine: its state, and its failures in words. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { printPage, probePageRender } from "../page-print.js";

const answer = (status: number, body = "") => ({
  fetch: async () => new Response(body, { status }),
});
const print = (deps: { fetch: () => Promise<Response> }, html = "<p>x</p>") =>
  printPage({ html, title: "T", paper: null }, deps).then(
    (r) => r.mimeType,
    (e: { code?: string }) => e.code
  );

beforeEach(() => {
  vi.stubEnv("PAGE_RENDER_URL", "http://page-render:3000/");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the pod's browser as an engine", () => {
  it("off, down and ok are three answers", async () => {
    expect(await probePageRender(answer(200))).toBe("ok");
    expect(await probePageRender(answer(503))).toBe("down");
    const gone = { fetch: () => Promise.reject(new TypeError("fetch failed")) };
    expect(await probePageRender(gone)).toBe("down");
    vi.stubEnv("PAGE_RENDER_URL", "");
    expect(await probePageRender(answer(200))).toBe("off");
    expect(await print(answer(200, "%PDF-1.4"))).toBe("PDF_ENGINE_OFF");
  });

  it("the pod's frame policy is read before anything the page wrote", async () => {
    let body = "";
    const deps = {
      fetch: async (_url: string, init?: RequestInit) => {
        body = String(init?.body);
        return new Response("%PDF-1.4");
      },
    };
    await printPage(
      { html: "<!doctype html>\n<p>x</p>", title: "T", paper: null },
      deps
    );
    // The very string the real browser is tested with (`print.engine.test.ts`).
    expect((JSON.parse(body) as { html: string }).html).toContain(
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'">`
    );
  });

  it("a page over the page door's 2 MB is refused, and nothing is sent", async () => {
    let sent = 0;
    const deps = {
      fetch: async () => {
        sent += 1;
        return new Response("%PDF-1.4");
      },
    };
    expect(await print(deps, "x".repeat(2 * 1024 * 1024 + 1))).toBe(
      "FILE_TOO_LARGE"
    );
    expect(sent).toBe(0);
  });

  it("a PDF is a PDF; busy or stopped is down; anything else is said", async () => {
    expect(await print(answer(200, "%PDF-1.4"))).toBe("application/pdf");
    for (const status of [408, 429, 500]) {
      expect(await print(answer(status)), `${status}`).toBe("PDF_ENGINE_DOWN");
    }
    expect(await print(answer(400, "no such option"))).toBe(
      "PDF_ENGINE_REFUSED"
    );
    expect(await print(answer(200, "<html>oops"))).toBe(
      "PDF_ENGINE_BAD_OUTPUT"
    );
  });
});
