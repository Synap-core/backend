/**
 * /welcome — the invited member's setup: connect your accounts, the apps your
 * admin trusts, keep your access. Three steps at most, none stored as a
 * checklist (done = what the pod shows; `_lib/welcome-model.ts`).
 *
 * Member-reachable (`MEMBER_CONSOLE_PATHS`): every read behind it is floored
 * on the caller. The invite's Done screen leads here; member Home carries one
 * quiet "Finish setting up" line while a step is open.
 */
import { headers } from "next/headers";
import { podHostOf } from "../start/_lib/pod-host";
import { WelcomeIsland } from "./_lib/welcome-island";

export const dynamic = "force-dynamic";

export default async function WelcomePage() {
  const h = await headers();
  return (
    <WelcomeIsland
      podHost={podHostOf(h)}
      identity={h.get("x-pod-admin-email") ?? undefined}
    />
  );
}
