/**
 * The page-preview worker with the render endpoint mocked: a success stores
 * the picture under the content's checksum; a failure or a timeout records
 * `pagePreviewError` and ends without throwing (no retry loop, the save has
 * already happened); the render request has the network off.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const mocks = vi.hoisted(() => ({
  doc: undefined as Record<string, unknown> | undefined,
  sets: [] as Array<Record<string, unknown>>,
  upload: vi.fn(),
  remove: vi.fn(),
  download: vi.fn(),
}));

vi.mock("@synap/database", (importOriginal) => {
  const update = () => ({
    set: (values: Record<string, unknown>) => {
      mocks.sets.push(values);
      return { where: async () => undefined };
    },
  });
  const tx = {
    select: (shape: Record<string, unknown>) => ({
      from: () => ({
        where: () =>
          "metadata" in shape
            ? { for: async () => [{ metadata: {} }] }
            : Promise.resolve([]),
      }),
    }),
    update,
  };
  return databaseMock(importOriginal, {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => (mocks.doc ? [mocks.doc] : []),
          }),
        }),
      }),
      update,
      transaction: async (fn: (t: unknown) => unknown) => fn(tx),
    },
    // The SQL writes become their parameters, readable by the assertions.
    drizzleSql: (_strings: TemplateStringsArray, ...values: unknown[]) =>
      values.filter((v) => typeof v === "string").join(" "),
  });
});

vi.mock("@synap/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/storage")>()),
  storage: {
    downloadBuffer: mocks.download,
    upload: mocks.upload,
    delete: mocks.remove,
    buildPath: (user: string, kind: string, id: string, ext: string) =>
      `users/${user}/${kind}/${id}.${ext}`,
  },
}));

import {
  handlePagePreview,
  screenshotRequest,
  withFrameCsp,
} from "./page-preview.js";

/** The page as the browser reads it out of the wrapper's `srcdoc`. */
const innerPage = (wrapper: string) =>
  (/ srcdoc="([^"]*)"><\/iframe>$/.exec(wrapper)?.[1] ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

const job = { data: { documentId: "doc-1" } };
const fetchMock = vi.fn();
const written = () => mocks.sets.map((s) => String(s.metadata)).join(" ");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sets.length = 0;
  mocks.doc = {
    userId: "user-1",
    type: "html",
    mimeType: "text/html",
    storageKey: "users/user-1/document/doc-1.html",
    metadata: {},
    contentRevision: 3,
    deletedAt: null,
  };
  mocks.download.mockResolvedValue(Buffer.from("<!doctype html><p>hi</p>"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("PAGE_RENDER_URL", "http://page-render:3000");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("handlePagePreview", () => {
  it("stores the picture and records it for this content", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));

    await expect(handlePagePreview(job)).resolves.toEqual({
      status: "rendered",
    });

    expect(mocks.upload).toHaveBeenCalledTimes(1);
    const [key, , options] = mocks.upload.mock.calls[0]!;
    expect(key).toMatch(/preview-[0-9a-f]{16}\.jpg$/);
    expect(options).toEqual({ contentType: "image/jpeg" });
    expect(written()).toContain("pagePreviews");
    expect(written()).toContain('"contentRevision":3');
  });

  it("asks for a render with the network off and a timeout", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1])));
    await handlePagePreview(job);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://page-render:3000/screenshot");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(init.body);
    const [pattern] = body.rejectRequestPattern;
    const refused = new RegExp(pattern);
    expect(refused.test("https://example.com/x.js")).toBe(true);
    expect(refused.test("ws://10.0.0.1/")).toBe(true);
    expect(refused.test("data:image/png;base64,AA")).toBe(false);
    expect(refused.test("blob:null/abc")).toBe(false);
    expect(innerPage(body.html)).toContain("connect-src 'none'");
  });

  it("draws the page in a frame that may run scripts and nothing else", () => {
    const { html } = screenshotRequest("<!doctype html><p>hi</p>");
    expect(html.match(/sandbox="[^"]*"/g)).toEqual(['sandbox="allow-scripts"']);
    // A CSP on the wrapper would be inherited and block the page's scripts.
    expect(html.slice(0, html.indexOf("<iframe"))).not.toContain(
      "Content-Security-Policy"
    );
    expect(innerPage(html)).toMatch(
      /^<!doctype html><meta http-equiv="Content-Security-Policy"/
    );
  });

  it("escapes a page that tries to leave the attribute", () => {
    const page = `<p title='a'>"</iframe><iframe src="https://example.com">&amp;</p>`;
    const { html } = screenshotRequest(page);
    expect(html.match(/<iframe/g)).toHaveLength(1);
    expect(html.match(/<\/iframe>/g)).toHaveLength(1);
    expect(innerPage(html).endsWith(page)).toBe(true);
  });

  it.each([
    ["a timeout", () => Promise.reject(new Error("The operation timed out"))],
    ["a refusal", async () => new Response("no", { status: 500 })],
  ])("records %s and does not throw", async (_name, answer) => {
    fetchMock.mockImplementation(answer);

    await expect(handlePagePreview(job)).resolves.toMatchObject({
      status: "failed",
    });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(written()).toContain("pagePreviewError");
  });

  it("renders nothing for markdown", async () => {
    mocks.doc = { ...mocks.doc, type: "markdown", mimeType: "text/markdown" };
    await expect(handlePagePreview(job)).resolves.toMatchObject({
      status: "skipped",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the doctype first", () => {
    expect(withFrameCsp("<!DOCTYPE html><p/>")).toMatch(
      /^<!DOCTYPE html><meta http-equiv/
    );
  });
});
