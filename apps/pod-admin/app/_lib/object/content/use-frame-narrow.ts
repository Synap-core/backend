/**
 * The host's search and stage filter on a view drawn in a frame (frame
 * contract 55, `CellFrameViewNarrow`). The frame is told once in its init
 * (read through the ref at init time, so a restarted frame starts on the
 * CURRENT narrow); a change after mount is POSTED to the running frame as a
 * `synap:update` carrying `context.narrow`, never a reload: the narrow is
 * not part of the frame's identity (`moduleFrameHostIdentity`), so a search
 * keystroke never rebuilds the iframe or re-runs its init.
 */
import { useEffect, useRef, type RefObject } from "react";
import {
  postToFrame,
  type CellFrameViewNarrow,
} from "@synap-core/types/cell-bridge";

/** The narrow by value: an equal object is the same narrow. PURE. */
export function narrowKey(narrow: CellFrameViewNarrow | null | undefined) {
  return JSON.stringify({
    search: narrow?.search ?? null,
    statuses: narrow?.statuses ?? null,
  });
}

/**
 * Returns a ref holding the current narrow (what `synap:init` carries) and
 * posts one `synap:update` when its value changes after the first render.
 */
export function useFrameNarrow(
  frameRef: RefObject<HTMLIFrameElement | null>,
  narrow: CellFrameViewNarrow | null | undefined
): RefObject<CellFrameViewNarrow | null | undefined> {
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  const key = narrowKey(narrow);
  // What the frame was last told (by its init, or by an update).
  const told = useRef(key);
  useEffect(() => {
    if (told.current === key) return;
    told.current = key;
    const frame = frameRef.current?.contentWindow;
    // No frame yet: its init will carry the current narrow.
    if (!frame) return;
    postToFrame(frame, {
      type: "synap:update",
      // An empty narrow clears it: the frame draws the whole saved view.
      context: { narrow: narrowRef.current ?? {} },
    });
  }, [key, frameRef]);
  return narrowRef;
}
