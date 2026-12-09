"use client";

/**
 * Engine — the Engine section's page: how the pod's processes, automations
 * and tools work together (the `engine-map` cell of the renderer bundle,
 * never drawn here) fills the screen, and one panel beside it holds the
 * section (Needs you now, Processes, Automations and Tools, what the map
 * leaves out) or the part the person selected on the map.
 * Decisions 8ec6b558 and 573c6a88; the layout is `MapSectionPage`'s.
 */

import { MapSectionPage } from "../components/map-section/map-section-page";

export default function EngineSectionPage() {
  return <MapSectionPage id="engine" />;
}
