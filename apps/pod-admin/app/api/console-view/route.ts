/**
 * "View as": `POST /api/console-view` `{ viewAs }`.
 *
 * A pod owner or admin views the console as their own role or one below it
 * (decision 7020a986, 29 Dec 2026), from their account menu. It saves the
 * choice through the pod's own door (`preferences.setViewAs`, the caller's own
 * preferences row, a higher level refused there), as the signed-in person: raw
 * caller, not the typed client, because the procedure is newer than the
 * generated `@synap-core/api-types` (`lib/pod-trpc.ts`).
 *
 * Then it sets the console-view cookie to a fresh nonce: the proxy's memory of
 * "which console?" keys on it (`lib/gate-cache.ts`), so the next page asks the
 * pod again instead of showing the old console for up to 30 s. The cookie
 * never decides anything: the pod's answer does.
 */

import { randomUUID } from "node:crypto";
import { CONSOLE_VIEW_AS } from "@synap-core/types/console";
import { apiSessionDenial } from "../../../lib/kratos";
import { callPodMutation } from "../../../lib/pod-trpc";
import {
  CONSOLE_VIEW_COOKIE,
  type PodConsoleView,
} from "../../../lib/route-policy";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const denied = await apiSessionDenial(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as {
    viewAs?: unknown;
  } | null;
  const viewAs = CONSOLE_VIEW_AS.find((level) => level === body?.viewAs);
  if (!viewAs) {
    return Response.json(
      { error: `viewAs must be one of: ${CONSOLE_VIEW_AS.join(", ")}` },
      { status: 400 }
    );
  }

  const res = await callPodMutation<PodConsoleView>(
    "preferences.setViewAs",
    { viewAs },
    req.headers
  );
  if (!res.ok) {
    return Response.json({ error: res.message }, { status: res.status });
  }

  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return Response.json(
    { ok: true, viewAs: res.data.viewAs },
    {
      headers: {
        "Set-Cookie": `${CONSOLE_VIEW_COOKIE}=${randomUUID()}; Path=/; HttpOnly; SameSite=Lax${secure}`,
        "Cache-Control": "no-store",
      },
    }
  );
}
