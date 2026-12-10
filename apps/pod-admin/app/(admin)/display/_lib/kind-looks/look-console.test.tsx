/**
 * An open look's canvas (Display console): Preview draws each part's cell
 * as its own page does, and says ONCE that Synap's default draws the other
 * parts in the app, with Choose a cell (founder, 7 Dec 2026); Real data draws the kind's
 * latest record as its card and its detail, through the one renderer
 * resolution, and ONLY on that view (the content-renderer tripwire lists
 * this file as a frame site on that condition). No record, and a failed
 * read, are said as such, never drawn as the other.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("../../../../_lib/object/content/rendered-object", () => ({
  RenderedObject: (p: {
    subject: { slot: string; entityId: string; profileSlug: string };
    fallback?: ReactNode;
    sayTooLarge?: boolean;
  }) => (
    <div>
      <p
        data-say-too-large={p.sayTooLarge ? "" : undefined}
        data-rendered={p.subject.slot}
        data-entity={p.subject.entityId}
        data-kind={p.subject.profileSlug}
      />
      <div data-fallback={p.subject.slot}>{p.fallback}</div>
    </div>
  ),
}));
vi.mock("../console/cell-preview", () => ({
  CellPreview: (p: { cellKey: string; invite?: { label: string } | null }) => (
    <p data-preview={p.cellKey} data-invite={p.invite?.label ?? ""} />
  ),
}));

import { en as shell } from "../copy";
import { en, kindLooksT } from "./copy";
import type { KindLookRow, PartLook } from "./kind-looks-model";
import { LookCanvas, lookSummary } from "./look-console";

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
  it("Preview draws each part's cell, says Synap's default once, and no record", () => {
    const out = renderToStaticMarkup(
      <LookCanvas
        row={ROW}
        view="preview"
        records={records()}
        onShowReal={() => {}}
        onChoose={() => {}}
      />
    );
    expect(out.match(/data-preview="[^"]+"/g)).toEqual([
      'data-preview="generated:account-kpi"',
    ]);
    // A cell made for a record invites to Real data.
    expect(out).toContain(`data-invite="${shell["action.showReal"]}"`);
    // The default part: drawn by the app, with ONE action.
    expect(out).toContain('data-preview-state="app"');
    expect(out).toContain(en["default.title"]);
    expect(out).toContain(en["default.choose"]);
    expect(out.match(new RegExp(en["default.choose"], "g"))).toHaveLength(1);
    expect(out).not.toContain("data-rendered");
  });

  it("says both parts once when the whole look is Synap's default", () => {
    const def = {
      name: "Synap default",
      source: "default" as const,
      chosenBy: "builtIn" as const,
      cellKey: "__entity-block",
    };
    const out = renderToStaticMarkup(
      <LookCanvas
        row={{ ...ROW, look: { card: def, detail: def }, chosenBy: "builtIn" }}
        view="preview"
        records={records()}
      />
    );
    // Never the built-in cell run as if pod admin could draw it.
    expect(out).not.toContain('data-preview="');
    expect(out.match(/data-preview-state="app"/g)).toHaveLength(1);
    expect(out).toContain("card and its detail");
    // No way to choose here (a request is waiting): no button.
    expect(out).not.toContain(en["default.choose"]);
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
    // An editor checks the look here: a card too large to run says so.
    expect(out.match(/data-say-too-large=""/g)).toHaveLength(2);
  });

  it("names a chosen cell pod admin cannot draw; only an unchosen part says Synap's default", () => {
    const out = renderToStaticMarkup(
      <LookCanvas row={ROW} view="real" records={records()} />
    );
    const card = out
      .split('data-fallback="entity-card"')[1]!
      .split("data-fallback=")[0]!;
    const detail = out.split('data-fallback="entity-detail"')[1]!;
    expect(card).toContain("Drawn by Account KPI card. Pod admin can’t draw");
    expect(card).not.toContain(en["preview.default"]);
    expect(detail).toContain(en["preview.default"]);
  });

  it("says Synap's default look for a default part that answers its built-in cell key", () => {
    // The live pod answers a default part WITH a cell key (Synap's built-in
    // cell): it is still Synap's default, never "a cell pod admin can't
    // draw" (founder dogfood, 8 Dec 2026, company kind's detail).
    const out = renderToStaticMarkup(
      <LookCanvas
        row={{
          ...ROW,
          look: {
            card: part("Account KPI card", "generated:account-kpi"),
            detail: {
              name: "Synap default",
              source: "default",
              chosenBy: "builtIn",
              cellKey: "__entity-block",
            },
          },
        }}
        view="real"
        records={records()}
      />
    );
    const detail = out.split('data-fallback="entity-detail"')[1]!;
    expect(detail).toContain(en["preview.default"]);
    expect(detail).not.toContain("Drawn by Synap default.");
  });

  it("says a kind with no record, and a failed read, never one as the other", () => {
    const none = renderToStaticMarkup(
      <LookCanvas row={ROW} view="real" records={records({ latest: null })} />
    );
    expect(none).toContain(en["real.none"].replace("{kind}", "Account"));
    expect(none).toContain('data-preview-state="empty"');
    expect(none).toContain(shell["state.empty.title"]);
    expect(none).not.toContain("data-rendered");
    const failed = renderToStaticMarkup(
      <LookCanvas
        row={ROW}
        view="real"
        records={records({ isError: true, latest: null })}
      />
    );
    expect(failed).toContain(en["real.failed"]);
    expect(failed).toContain('data-preview-state="failed"');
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

describe("the look page's summary says what draws the kind (review round, 8 Dec 2026)", () => {
  it("names its card and detail, never the Looks list's hint again", () => {
    const t = kindLooksT();
    const said = lookSummary(ROW.look, t);
    expect(said).toBe("Card: Account KPI card · Detail: Synap default");
    expect(said).not.toBe(en["section.hint"]);
    expect(lookSummary(null, t)).toBeUndefined();
    expect(lookSummary("failed", t)).toBeUndefined();
  });
});
