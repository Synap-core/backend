/**
 * An open look's canvas (Display console): Preview draws each part's cell
 * as its own page does, or Synap's default mark; Real data draws the kind's
 * latest record as its card and its detail, through the one renderer
 * resolution, and ONLY on that view (the content-renderer tripwire lists
 * this file as a frame site on that condition). No record, and a failed
 * read, are said as such, never drawn as the other.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("../../../../_lib/object/content/rendered-object", () => ({
  RenderedObject: (p: {
    subject: { slot: string; entityId: string; profileSlug: string };
  }) => (
    <p
      data-rendered={p.subject.slot}
      data-entity={p.subject.entityId}
      data-kind={p.subject.profileSlug}
    />
  ),
}));
vi.mock("../console/cell-preview", () => ({
  CellPreview: (p: { cellKey: string }) => <p data-preview={p.cellKey} />,
}));

import { en } from "./copy";
import type { KindLookRow, PartLook } from "./kind-looks-model";
import { LookCanvas } from "./look-console";

const part = (name: string, cellKey: string | null): PartLook => ({
  name,
  source: cellKey ? "pod" : "default",
  chosenBy: cellKey ? "pod" : "builtIn",
  cellKey,
});
const ROW: KindLookRow = {
  slug: "account",
  name: "Account",
  workspaceId: null,
  look: {
    card: part("Account KPI card", "generated:account-kpi"),
    detail: part("Synap default", null),
  },
  chosenBy: "pod",
};
const records = (
  over: Partial<Parameters<typeof LookCanvas>[0]["records"]> = {}
) => ({
  isLoading: false,
  isError: false,
  refetch: () => {},
  latest: { id: "e-1", title: "Northwind", workspaceId: "ws-1" },
  ...over,
});

describe("an open look's canvas", () => {
  it("Preview draws each part's cell, or Synap's default mark, and no record", () => {
    const out = renderToStaticMarkup(
      <LookCanvas row={ROW} view="preview" records={records()} />
    );
    expect(out.match(/data-preview="[^"]+"/g)).toEqual([
      'data-preview="generated:account-kpi"',
    ]);
    expect(out).toContain(en["preview.default"]);
    expect(out).not.toContain("data-rendered");
  });

  it("Real data draws the latest record as its card and its detail", () => {
    const out = renderToStaticMarkup(
      <LookCanvas row={ROW} view="real" records={records()} />
    );
    expect(out.match(/data-rendered="[^"]+"/g)).toEqual([
      'data-rendered="entity-card"',
      'data-rendered="entity-detail"',
    ]);
    expect(out.match(/data-entity="e-1"/g)).toHaveLength(2);
    expect(out.match(/data-kind="account"/g)).toHaveLength(2);
    expect(out).not.toContain("data-preview");
  });

  it("says a kind with no record, and a failed read, never one as the other", () => {
    const none = renderToStaticMarkup(
      <LookCanvas row={ROW} view="real" records={records({ latest: null })} />
    );
    expect(none).toContain(en["real.none"].replace("{kind}", "Account"));
    expect(none).not.toContain("data-rendered");
    const failed = renderToStaticMarkup(
      <LookCanvas
        row={ROW}
        view="real"
        records={records({ isError: true, latest: null })}
      />
    );
    expect(failed).toContain(en["real.failed"]);
    expect(failed).not.toContain(en["real.none"].replace("{kind}", "Account"));
  });

  it("opens on Preview: the record's frames mount only when Real data is chosen", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./look-console.tsx", import.meta.url)),
      "utf8"
    );
    expect(source).toMatch(/useState<LookView>\("preview"\)/);
  });
});
