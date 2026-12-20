"use client";

/**
 * `/open/session/:id` — the shared session body (`SessionBody`) in the
 * receiver card. The console's `/sessions/:id` redirects here
 * (`WORK_MOVED_TO_APP`, lib/console-nav.ts).
 */

import { useSearchParams } from "next/navigation";
import { objectNavViewApplies } from "@synap-core/types/navigation";
import { SessionBody } from "../../_lib/object/views/session-body";
import { OPEN_FRAME } from "../open-shell";

export function SessionView({ id }: { id: string }) {
  // `?view=room` (a lens door's `view`, `objectDoorExit`): its room opens
  // beside the session on arrival.
  const view = useSearchParams()?.get("view");
  return (
    <SessionBody
      id={id}
      frame={OPEN_FRAME}
      openRoom={objectNavViewApplies("session", view)}
    />
  );
}
