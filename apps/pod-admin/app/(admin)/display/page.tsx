import { redirect } from "next/navigation";
import { defaultDisplayTabHref } from "./_lib/display-tabs";

/** `/display` lands on the console's first section (`display-tabs.ts`). */
export default function DisplayPage() {
  redirect(defaultDisplayTabHref());
}
