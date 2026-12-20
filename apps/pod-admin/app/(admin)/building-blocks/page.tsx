import { redirect } from "next/navigation";
import { blocksLandingHref } from "../display/_lib/display-tabs";

/** `/building-blocks` lands on its first part, Cells (`display-tabs.ts`). */
export default function BuildingBlocksPage() {
  redirect(blocksLandingHref());
}
