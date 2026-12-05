import { redirect } from "next/navigation";
import { displayTabLanding } from "../_lib/display-tabs";

/** `/display/looks` lands on the tab's first part (`display-tabs.ts`). */
export default function DisplayLooksPage() {
  redirect(displayTabLanding("looks"));
}
