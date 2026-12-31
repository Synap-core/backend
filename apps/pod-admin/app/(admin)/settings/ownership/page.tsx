/**
 * /settings/ownership — who owns the pod, and handing it over. The owner's
 * page. A pod admin the proxy knows is not the owner gets the console's usual
 * refusal; when the pod could not say which they are, the page asks it
 * (`owner-card.tsx`). Either way only the pod decides: `workspaces.changeOwner`
 * refuses anyone but the owner.
 */
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  CONSOLE_POD_ROLE_HEADER,
  CONSOLE_VIEW_AS_HEADER,
  parseViewAs,
} from "../../../../lib/route-policy";
import { OwnershipView } from "./_lib/owner-card";

export const dynamic = "force-dynamic";

export default async function OwnershipPage() {
  const h = await headers();
  const { podRole } = parseViewAs(
    h.get(CONSOLE_POD_ROLE_HEADER),
    h.get(CONSOLE_VIEW_AS_HEADER)
  );
  if (podRole === "admin") redirect("/forbidden?for=owner");
  return <OwnershipView />;
}
