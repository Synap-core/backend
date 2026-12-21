import { redirect } from "next/navigation";
import { legacyDisplayDestination } from "../_lib/display-tabs";

/**
 * Every old `/display/...` address (the page is gone as a name): it lands on
 * the place's new home, its query kept, or on Views for an address that was
 * never a page (`legacyDisplayDestination`, tested in `display-tabs.test.ts`).
 */
export default async function LegacyDisplayPage({
  params,
  searchParams,
}: {
  params: Promise<{ path?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { path } = await params;
  redirect(legacyDisplayDestination(path, await searchParams));
}
