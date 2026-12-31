/**
 * /welcome — the invited member's setup: connect your accounts, the apps your
 * admin trusts, connect your AI, keep your access. None is stored as a
 * checklist (done = what the pod shows; `_lib/welcome-model.ts`). An admin
 * gets the two steps about themselves. `?step=<id>` opens on that step.
 *
 * Member-reachable (`MEMBER_CONSOLE_PATHS`): every read behind it is floored
 * on the caller. The invite's Done screen leads here, and so does each step of
 * Home's "Get set up" card.
 */
import { headers } from "next/headers";
import { podHostOf } from "../start/_lib/pod-host";
import { CONSOLE_ROLE_HEADER } from "../../lib/route-policy";
import { WelcomeIsland } from "./_lib/welcome-island";
import { PERSONAL_STEP_IDS, WELCOME_STEP_IDS } from "./_lib/welcome-model";

export const dynamic = "force-dynamic";

export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string }>;
}) {
  const h = await headers();
  const { step } = await searchParams;
  return (
    <WelcomeIsland
      podHost={podHostOf(h)}
      identity={h.get("x-pod-admin-email") ?? undefined}
      ids={
        h.get(CONSOLE_ROLE_HEADER) === "admin" ? PERSONAL_STEP_IDS : undefined
      }
      asked={WELCOME_STEP_IDS.find((id) => id === step) ?? null}
    />
  );
}
