import { redirect } from "next/navigation";
import { displayTabLanding } from "../_lib/display-tabs";

/** `/display/blocks` lands on the tab's first part (`display-tabs.ts`). */
export default function DisplayBlocksPage() {
  redirect(displayTabLanding("blocks"));
}
