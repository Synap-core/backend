"use client";

/**
 * A pod app's own mark: the picture its description names (`podConsent.icon`),
 * else its initials on its identity colour (the console's one monogram rule,
 * `identityMarkFace`). A picture that does not load draws the initials.
 *
 * `icon` comes from the server, which sends it only for an app the pod's admin
 * approved or this person already allowed, and only from the app's own origin.
 * Never pass an address read anywhere else.
 *
 * Decorative: the app's name is always written beside it.
 */
import { useState } from "react";
import { identityMarkFace } from "../identity-mark/identity-mark-model";

export interface AppIdentity {
  /** Its client id: the initials' colour is stable from it. */
  id: string;
  name: string;
  icon?: string | null;
}

/** The mark's box, shared with the empty plate that waits for it. */
export const APP_MARK_BOX = "h-20 w-20 shrink-0 rounded-2xl";

export function AppMark({ app }: { app: AppIdentity }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (app.icon && broken !== app.icon) {
    return (
      <img
        src={app.icon}
        alt=""
        data-app-mark="icon"
        // The page's address carries the sign-in request: never sent along.
        referrerPolicy="no-referrer"
        className={`${APP_MARK_BOX} object-cover`}
        onError={() => setBroken(app.icon ?? null)}
      />
    );
  }
  const face = identityMarkFace({ id: app.id, name: app.name });
  return (
    <span
      aria-hidden
      data-app-mark="initials"
      className={`${APP_MARK_BOX} type-title flex items-center justify-center font-semibold`}
      style={{ backgroundColor: face.color, color: "var(--synap-paper)" }}
    >
      {face.initials}
    </span>
  );
}
