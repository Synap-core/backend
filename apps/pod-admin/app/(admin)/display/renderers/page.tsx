import { redirect } from "next/navigation";
import { legacyDisplayRedirect } from "../_lib/display-tabs";

/**
 * The old address `/display/renderers`, from before the four tabs (decision
 * 284356a7): it lands on the place's new home, with its query.
 */
export default async function LegacyRenderersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  redirect(legacyDisplayRedirect("renderers", await searchParams));
}
