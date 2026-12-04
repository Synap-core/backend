"use client";

/**
 * A pending change on an ENTITY, drawn by the entity's own renderer cell
 * when that cell declared it draws a proposed state (frame contract v9,
 * design fe9803a4 §2.2, founder decision F1). The cell gets only the fields
 * the request sets (`proposedFrameState`) and writes nothing while it draws
 * them. Any other case keeps the page's own drawing (`children`: the field
 * list with its marks, `ProposedObject`): no renderer, a cell that did not
 * declare the input, a reader the entity refuses, a create, a decided
 * request. The request frame around it stays the page's (`ProposedFrame`).
 */

import type { ReactNode } from "react";
import type { CellFrameProposed } from "@synap-core/types/cell-bridge";
import { RenderedObject } from "../../_lib/object/content/rendered-object";

export function ProposedRendered({
  entityId,
  profileSlug,
  workspaceId,
  title,
  proposed,
  children,
}: {
  entityId: string | null;
  /** The entity's kind, read with it (`useRecordDefinitions`). */
  profileSlug: string | null;
  workspaceId: string | null;
  title: string;
  /** Null: the page's own drawing. */
  proposed: CellFrameProposed | null;
  /** The page's own drawing of the change. */
  children: ReactNode;
}) {
  if (!proposed || !entityId || !profileSlug) return <>{children}</>;
  return (
    <RenderedObject
      subject={{
        kind: "entity",
        slot: "entity-detail",
        entityId,
        profileSlug,
      }}
      workspaceId={workspaceId}
      title={title}
      proposed={proposed}
      fallback={children}
    />
  );
}
