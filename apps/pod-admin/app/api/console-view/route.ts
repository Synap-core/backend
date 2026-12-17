/**
 * "Show pod operations" — `POST /api/console-view` `{ showOperations }`.
 *
 * The pod owner's own switch (founder, 15 Dec 2026, managed pods U1/U2): off,
 * they are shown the member console; on, the admin console; they can change
 * it at any time from their account menu. It saves the choice through the
 * pod's own door (`preferences.setShowOperations`, the caller's own
 * preferences row), as the signed-in person: raw caller, not the typed client,
 * because the procedure is newer than the generated `@synap-core/api-types`
 * (`lib/pod-trpc.ts`).
 *
 * Then it sets the console-view cookie to a fresh nonce: the proxy's memory of
 * "which console?" keys on it (`lib/gate-cache.ts`), so the next page asks the
 * pod again instead of showing the old console for up to 30 s. The cookie
 * never decides anything: the pod's answer does.
 */

import { randomUUID } from "node:crypto";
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
    showOperations?: unknown;
  } | null;
  if (typeof body?.showOperations !== "boolean") {
    return Response.json(
      { error: "showOperations must be true or false" },
      { status: 400 }
    );
  }

  const res = await callPodMutation<PodConsoleView>(
    "preferences.setShowOperations",
    { showOperations: body.showOperations },
    req.headers
  );
  if (!res.ok) {
    return Response.json({ error: res.message }, { status: res.status });
  }

  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return Response.json(
    { ok: true, view: res.data.view },
    {
      headers: {
        "Set-Cookie": `${CONSOLE_VIEW_COOKIE}=${randomUUID()}; Path=/; HttpOnly; SameSite=Lax${secure}`,
        "Cache-Control": "no-store",
      },
    }
  );
}
