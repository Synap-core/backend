"use client";

import type { ReactNode } from "react";
import { GALLERY_TILE } from "../../../components/gallery-card";
import { objectMark } from "../../../../_lib/object/kind-icon";
import { CellThumb, IdentityMark } from "../console/cell-thumb";
import { kindLooksT } from "./copy";
import type { KindLookRow } from "./kind-looks-model";

/**
 * A look's tile preview, every state in its own words (code review U3): its
 * read in flight (a pulse), its read failed, its card drawn by a cell (the
 * cell, small), Synap's default look, or a look the app draws.
 */
export function LookThumb({ row }: { row: KindLookRow }) {
  const t = kindLooksT();
  const mark = objectMark(row.slug);
  const box = (body: ReactNode) => (
    <div
      aria-hidden
      inert
      className={`relative ${GALLERY_TILE} w-full overflow-hidden rounded-xl bg-foreground/[0.03] ring-1 ring-inset ring-foreground/[0.06]`}
    >
      <div className="absolute inset-0">{body}</div>
    </div>
  );
  if (row.look === null) {
    return box(
      <div className="h-full w-full rounded-xl bg-foreground/[0.05] shimmer-pulse" />
    );
  }
  if (row.look === "failed") {
    return box(
      <IdentityMark
        Icon={mark.Icon}
        color={mark.color}
        label={t("state.failed")}
      />
    );
  }
  const card = row.look.card;
  return (
    <CellThumb
      id={row.slug}
      cellKey={card.cellKey}
      Icon={mark.Icon}
      color={mark.color}
      title={row.name}
    />
  );
}
