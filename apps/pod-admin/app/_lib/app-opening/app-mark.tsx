"use client";

/**
 * A pod app's own mark: its picture (`podConsent.icon`), else its initials on
 * its identity colour (the console's one monogram rule, `identityMarkFace`).
 *
 * The picture is inline bytes the pod read, drawn through the console's one
 * image door (`InlinePicture`): this page never contacts the app's address. The
 * server sends it only for an app the pod's admin approved or this person
 * already allowed.
 *
 * Decorative: the app's name is always written beside it.
 */
import { identityMarkFace } from "../identity-mark/identity-mark-model";
import { InlinePicture } from "../media/media-view";

export interface AppIdentity {
  /** Its client id: the initials' colour is stable from it. */
  id: string;
  name: string;
  icon?: string | null;
}

/** The mark's box, shared with the empty plate that waits for it. */
export const APP_MARK_BOX = "h-20 w-20 shrink-0 rounded-2xl";

export function AppMark({ app }: { app: AppIdentity }) {
  const face = identityMarkFace({ id: app.id, name: app.name });
  return (
    <InlinePicture
      value={app.icon}
      edge={80}
      className={`${APP_MARK_BOX} object-cover`}
      fallback={
        <span
          aria-hidden
          data-app-mark="initials"
          className={`${APP_MARK_BOX} type-title flex items-center justify-center font-semibold`}
          style={{ backgroundColor: face.color, color: "var(--synap-paper)" }}
        >
          {face.initials}
        </span>
      }
    />
  );
}
