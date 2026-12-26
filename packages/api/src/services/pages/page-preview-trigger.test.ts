/**
 * Saving an html page asks for its picture, from either ear (the create event
 * and the after-save reactor's `queuePagePreview`); a markdown document asks for nothing.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const mocks = vi.hoisted(() => ({
  row: undefined as { type: string; mimeType: string } | undefined,
  enqueue: vi.fn(),
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => (mocks.row ? [mocks.row] : []),
          }),
        }),
      }),
    },
  })
);
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  enqueuePagePreview: mocks.enqueue,
}));

import {
  pagePreviewCreateHook,
  queuePagePreview,
} from "./page-preview-trigger.js";

const page = { type: "html", mimeType: "text/html" };
const markdown = { type: "markdown", mimeType: "text/markdown" };
const created = (data: Record<string, unknown>) =>
  ({
    eventType: "document.create.completed",
    subjectId: "doc-1",
    data,
  }) as unknown as Parameters<typeof pagePreviewCreateHook>[0];
const boss = { send: vi.fn() };

beforeEach(() => vi.clearAllMocks());

describe("page preview trigger", () => {
  it("queues a picture when an html page is created", async () => {
    await pagePreviewCreateHook(created(page));
    expect(mocks.enqueue).toHaveBeenCalledWith({ documentId: "doc-1" });
  });

  it("queues nothing when a markdown document is created", async () => {
    await pagePreviewCreateHook(created(markdown));
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("queues on an html page's save, not a markdown one's", async () => {
    mocks.row = page;
    await queuePagePreview("doc-1", boss);
    expect(mocks.enqueue).toHaveBeenCalledWith({ documentId: "doc-1" }, boss);

    mocks.enqueue.mockClear();
    mocks.row = markdown;
    await queuePagePreview("doc-1", boss);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("never fails the save when the queue is down", async () => {
    mocks.enqueue.mockRejectedValueOnce(new Error("no queue"));
    await expect(pagePreviewCreateHook(created(page))).resolves.toBeUndefined();
  });
});
