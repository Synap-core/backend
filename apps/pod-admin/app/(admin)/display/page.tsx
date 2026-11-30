import { redirect } from "next/navigation";
import { defaultDisplayTabHref } from "./_lib/display-tabs";

/** `/display` lands on the first tab of the one tab list. */
export default function DisplayPage() {
  redirect(defaultDisplayTabHref());
}
