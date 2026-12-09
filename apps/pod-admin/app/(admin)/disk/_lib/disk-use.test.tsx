/**
 * Storage › What uses the disk (ui-design 2b7e9075 A), rendered in each state.
 *
 * Rows, each ruling out a wrong outcome:
 *  - measured: each category with its size, the backup parts, and "System
 *    and other" when every category is measured;
 *  - a category not measured: "Not measured yet", never "0 B", and other
 *    waits (rules out "unmeasured reads as nothing used");
 *  - a host that reports no disk: said, no rows; a failed read: the failure
 *    with Retry, never the "no disk" note.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/disk",
}));

import { DiskUseSection, type StorageUsageLike } from "./disk-use";

const GB = 1024 ** 3;
const usage = (
  over: Partial<StorageUsageLike["disks"][number]> = {}
): StorageUsageLike => ({
  hostRead: "ok",
  disks: [
    {
      label: "data",
      totalBytes: 80 * GB,
      usedBytes: 62 * GB,
      availBytes: 18 * GB,
      otherBytes: 9 * GB,
      categories: [
        { key: "database", bytes: 10 * GB },
        { key: "files", bytes: 7 * GB },
        {
          key: "backups",
          bytes: 21 * GB,
          parts: [
            { key: "dumps", bytes: 13 * GB },
            { key: "mirror", bytes: 7 * GB },
            { key: "cache", bytes: 1 * GB },
          ],
        },
        { key: "images", bytes: 9 * GB },
        { key: "buildCache", bytes: 6 * GB },
      ],
      ...over,
    },
  ],
});
const html = (state: Parameters<typeof DiskUseSection>[0]["state"]) =>
  renderToStaticMarkup(<DiskUseSection state={state} />);

describe("DiskUseSection", () => {
  it("measured: each category with its size, the backup parts and the rest", () => {
    const out = html({ kind: "ready", usage: usage() });
    expect(out).toContain("What uses the disk");
    expect(out).toContain("Data disk");
    expect(out).toContain("Local backup copies");
    expect(out).toContain("Database copies 13");
    expect(out).toContain("System and other");
    expect(out).toContain('data-testid="disk-use-row-other"');
    expect(out).not.toContain("Not measured yet");
  });

  it("a category not measured: said, never 0, and the rest waits", () => {
    const out = html({
      kind: "ready",
      usage: usage({
        otherBytes: null,
        categories: [
          { key: "database", bytes: null },
          { key: "files", bytes: 7 * GB },
        ],
      }),
    });
    expect(out).toContain("Not measured yet");
    expect(out).toContain("Shown once every part above is measured");
    expect(out).not.toMatch(/>0 B</);
  });

  it("a host with no disk: said, no rows; a failed read: Retry, never the note", () => {
    const none = html({
      kind: "ready",
      usage: { hostRead: "absent", disks: [] },
    });
    expect(none).toContain("doesn’t report its disks yet");
    expect(none).not.toContain("disk-use-row-");
    const failed = html({ kind: "failed", onRetry: () => {} });
    expect(failed).toContain("Couldn’t read what uses the disk.");
    expect(failed).toContain("Retry");
    expect(failed).not.toContain("doesn’t report its disks");
  });
});
