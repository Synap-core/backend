import type { ReactNode } from "react";
import { PlaceFrame } from "../display/_lib/display-frame";

/**
 * Building blocks: one header, the part switch (Cells, Renderers), the
 * search and filter row, then the part's page.
 */
export default function BuildingBlocksLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <PlaceFrame>{children}</PlaceFrame>;
}
