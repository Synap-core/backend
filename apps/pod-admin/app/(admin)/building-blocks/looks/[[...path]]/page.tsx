import { redirect } from "next/navigation";
import { legacyDisplayDestination } from "../../../display/_lib/display-tabs";

/**
 * The old Looks addresses (`/building-blocks/looks/...`, interim and
 * unlisted since the structure lane): a kind's look is now the "Default
 * view" of its own page, the lists are Building blocks › In use. Same
 * destinations as the old `/display/looks/...` ones, the query kept.
 */
export default async function LegacyLooksPage({
  params,
  searchParams,
}: {
  params: Promise<{ path?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { path } = await params;
  redirect(
    legacyDisplayDestination(["looks", ...(path ?? [])], await searchParams)
  );
}
