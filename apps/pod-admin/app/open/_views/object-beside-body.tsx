"use client";

/**
 * The body of the drawer beside a frame (`object-beside.tsx`): the object's
 * OWN page, the one `/open/<kind>/<id>` draws, in a third frame
 * (`BESIDE_FRAME`: no card, no crumbs, the rail under the body), so the
 * drawer and the page never draw the object apart. Loaded on the first open.
 */

import type { ReactNode } from "react";
import { PageSkeleton } from "../../(admin)/components/page-header";
import type { BesideTarget } from "../../_lib/object/content/frame-open-beside";
import { ObjectPage } from "../../_lib/object/object-page";
import { OpenInAppLink } from "../../_lib/object/open-in-app-link";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";
import { GoalObject } from "../../_lib/object/views/goal-object";
import { ProcessObject } from "../../_lib/object/views/process-object";
import { SessionBody } from "../../_lib/object/views/session-body";
import { EntityView } from "./entity-view";

/** The drawer as an object page's frame: the page itself, narrow. */
export const BESIDE_FRAME: ObjectFrame = {
  loading: (label) => <PageSkeleton rows={3} label={label} />,
  failure: ({ kind, id, failure, openIn: inApp = true }) => (
    <ObjectPage
      narrow
      header={{
        kind,
        title: failure.title,
        summary: failure.message,
        status: { kind: "unknown", label: failure.chip },
        secondaryActions: inApp ? (
          <OpenInAppLink type={kind} id={id} />
        ) : undefined,
      }}
    />
  ),
  object: (props) => <ObjectPage {...props} narrow />,
  // "Run again" and the like land on the object's own page.
  pathFor: (kind, id) => `/open/${kind}/${encodeURIComponent(id)}`,
};

/** The object's own page, drawn in the drawer. */
export function BesideObject({
  target,
  viewerIsPodAdmin,
}: {
  target: BesideTarget;
  viewerIsPodAdmin: boolean;
}): ReactNode {
  switch (target.kind) {
    case "entity":
      return <EntityView id={target.id} frame={BESIDE_FRAME} />;
    case "session":
      return <SessionBody id={target.id} frame={BESIDE_FRAME} />;
    case "playbook":
      return (
        <ProcessObject
          id={target.id}
          frame={BESIDE_FRAME}
          viewerIsPodAdmin={viewerIsPodAdmin}
        />
      );
    case "track":
      return <GoalObject id={target.id} frame={BESIDE_FRAME} />;
  }
}
