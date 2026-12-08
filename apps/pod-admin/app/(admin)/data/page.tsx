"use client";

/**
 * Data — the Data section's page: Kinds and Entities (Documents and files
 * join in plan Lane D), then the pod's data map: the `data-map` cell of the
 * renderer bundle (graph consolidation step 7), never drawn here.
 * Decision 8ec6b558; the cards are `SectionHub`'s.
 */

import { GraphMapSection } from "../../_lib/graph-cell/graph-cell";
import { SectionHub } from "../components/section-hub";

export default function DataSectionPage() {
  return <SectionHub id="data" map={<GraphMapSection map="data-map" />} />;
}
