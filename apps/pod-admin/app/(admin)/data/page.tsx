"use client";

/**
 * Data — the Data section's page: the pod's data map (the `data-map` cell of
 * the renderer bundle, never drawn here) fills the screen, and one panel
 * beside it holds the section (Needs you now, Kinds and Entities, what the
 * map leaves out) or the kind the person selected on the map.
 * Decisions 8ec6b558 and 573c6a88; the layout is `MapSectionPage`'s.
 */

import { MapSectionPage } from "../components/map-section/map-section-page";

export default function DataSectionPage() {
  return <MapSectionPage id="data" />;
}
