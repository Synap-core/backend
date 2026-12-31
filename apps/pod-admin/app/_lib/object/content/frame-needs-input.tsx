"use client";

import type { ReactNode } from "react";
import { MousePointerClick } from "lucide-react";
import { PreviewState } from "../../../(admin)/display/_lib/console/preview-state";
import { frameT } from "./frame-copy";

/**
 * A module cell or a page opened without what it draws (`synap:error`, reason
 * `needs-subject`): nothing failed, so Display's NOTHING TO SHOW state, with
 * no Retry that could not succeed.
 */
export function FrameNeedsInput({ door }: { door?: ReactNode }) {
  return (
    <PreviewState
      kind="empty"
      Icon={MousePointerClick}
      title={frameT()("renderer.needsInput")}
      door={door}
    />
  );
}
