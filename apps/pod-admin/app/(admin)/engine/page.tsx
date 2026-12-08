"use client";

/**
 * Engine — the Engine section's page: Processes, Automations and Tools
 * (Running now joins in plan Lane D), then how they work together: the
 * `engine-map` cell of the renderer bundle (graph consolidation step 7),
 * never drawn here.
 * Decision 8ec6b558; the cards are `SectionHub`'s.
 */

import { GraphMapSection } from "../../_lib/graph-cell/graph-cell";
import { SectionHub } from "../components/section-hub";

export default function EngineSectionPage() {
  return <SectionHub id="engine" map={<GraphMapSection map="engine-map" />} />;
}
