"use client";

/**
 * `/open/:type/:id` — route a parsed link to its page.
 *
 * Hosted kinds (`HOST_TYPES`) render here through the shared object skin
 * (`app/_lib/object`), one file each under `../../_views/`. Every other known
 * kind is a BOUNCE: a card that names the object (from
 * `diagnose.resolveOpen`, the same user-floored resolver the desktop uses)
 * and hands it to the app, except a space this reader sees, whose map is
 * drawn here (`MapView`, decision 2fc8b713). A project is hosted: its page
 * opens on its Home (`ProjectView`, lane G2). This file keeps
 * only the parse outcome, the identity frame and the routing.
 */

import { ConsoleRoleProvider } from "../../../(admin)/components/side-nav-role";
import { BesideHost } from "../../../_lib/beside/beside-host";
import { BesideSlot } from "../../../_lib/beside/beside-panel";
import { ReceiverIdentityProvider } from "../../../_lib/receiver-shell";
import {
  SURFACE_ANCHOR_HOST_TYPES,
  labelForOpenType,
  type ParsedOpen,
} from "../../open-params";
import { AttachedSurfaceView } from "../../_views/attached-surface-view";
import { OpenMessage } from "../../open-shell";
import { AgentView } from "../../_views/agent-view";
import { AutomationView } from "../../_views/automation-view";
import { BounceView } from "../../_views/bounce-view";
import { MapView } from "../../_views/map-view";
import { opensOnMap } from "../../open-model";
import type { SpaceMapLayer } from "../../../_lib/space-map/layer";
import { CapabilityView } from "../../_views/capability-view";
import { CellView } from "../../_views/cell-view";
import { ChannelView } from "../../_views/channel-view";
import { DocumentView } from "../../_views/document-view";
import { DocumentPrintView } from "../../_views/document-print-view";
import { EntityView } from "../../_views/entity-view";
import { PlaybookView } from "../../_views/playbook-view";
import { ProjectView } from "../../_views/project-view";
import { RunView } from "../../_views/run-view";
import { SessionView } from "../../_views/session-view";
import { SkillView } from "../../_views/skill-view";
import { ToolView } from "../../_views/tool-view";
import { TrackView } from "../../_views/track-view";
import { ViewView } from "../../_views/view-view";

interface SurfaceProps {
  parsed: ParsedOpen;
  /** `?flowType=` off the link — a run's address. Validated by the run page. */
  flowType?: string;
  /** Shapes what is OFFERED (a space's console page, pod-wide verbs); never a gate. */
  viewerIsPodAdmin: boolean;
  /**
   * `?surface=` off the link (`parseOpenSurfaceParam`): one surface attached
   * to the object, which the page opens on (Surfaces P3).
   */
  surface?: string | null;
  /**
   * `?layer=` off the link (`parseMapLayer`): the focus of a space's or a
   * project's map.
   */
  layer?: SpaceMapLayer | null;
  /**
   * `?print=1` off the link (`parseOpenPrintParam`): a document opens in its
   * print view (Share → Download a copy: "Print", or "PDF" when the pod
   * does not make it).
   */
  print?: boolean;
}

/**
 * The role is provided too, so every door on the page offers only the
 * console pages this viewer may open.
 */
export function OpenSurface({
  podHost,
  identity,
  canGoHome,
  ...props
}: SurfaceProps & {
  podHost?: string;
  identity?: string;
  /** The reader is a member or an admin: the mark leads Home. */
  canGoHome?: boolean;
}) {
  return (
    <ReceiverIdentityProvider
      podHost={podHost}
      identity={identity}
      canGoHome={canGoHome}
    >
      <ConsoleRoleProvider role={props.viewerIsPodAdmin ? "admin" : "member"}>
        {/* A frame on this page opens an object beside it, as in the
            console (`app/_lib/beside`). */}
        {/* Turning it off is offered only to a reader with the console:
            its side nav turns it back on (the same choice, per person). */}
        <BesideHost email={identity} canSwitchOff={canGoHome === true}>
          <div className="flex">
            <div className="min-w-0 flex-1">
              <OpenSurfaceBody {...props} />
            </div>
            <BesideSlot placement="page" />
          </div>
        </BesideHost>
      </ConsoleRoleProvider>
    </ReceiverIdentityProvider>
  );
}

function OpenSurfaceBody({
  parsed,
  flowType,
  viewerIsPodAdmin,
  surface,
  layer = null,
  print = false,
}: SurfaceProps) {
  if (
    surface &&
    parsed.status === "host" &&
    (SURFACE_ANCHOR_HOST_TYPES as readonly string[]).includes(parsed.type)
  ) {
    return (
      <AttachedSurfaceView
        anchor={{
          kind: parsed.type as (typeof SURFACE_ANCHOR_HOST_TYPES)[number],
          id: parsed.id,
        }}
        surfaceId={surface}
      />
    );
  }
  // `?print=1` on a document: its print view, a rung beside the document's
  // page (like an attached surface above), so the switch below keeps ONE
  // component per kind (the proposal-object-pages tripwire reads it).
  if (print && parsed.status === "host" && parsed.type === "document") {
    return <DocumentPrintView id={parsed.id} />;
  }
  switch (parsed.status) {
    case "invalid-id":
      return (
        <OpenMessage
          kind={parsed.type}
          title="This link isn’t valid"
          message={`The address doesn’t look like a Synap ${labelForOpenType(parsed.type).toLowerCase()}. Check the link and try again.`}
          chip="Invalid link"
        />
      );
    case "not-found":
      return (
        <OpenMessage
          kind="open"
          title="Nothing here"
          message="This address isn’t a Synap object this page can open."
          chip="Not found"
        />
      );
    case "bounce":
      if (opensOnMap(parsed)) {
        return (
          <MapView
            type={parsed.type}
            id={parsed.id}
            layer={layer}
            viewerIsPodAdmin={viewerIsPodAdmin}
          />
        );
      }
      return (
        <BounceView
          type={parsed.type}
          id={parsed.id}
          viewerIsPodAdmin={viewerIsPodAdmin}
        />
      );
    case "host":
      switch (parsed.type) {
        case "entity":
          return <EntityView id={parsed.id} />;
        case "view":
          return <ViewView id={parsed.id} />;
        case "automation":
          return <AutomationView id={parsed.id} />;
        case "session":
          return <SessionView id={parsed.id} />;
        case "playbook":
          return (
            <PlaybookView id={parsed.id} viewerIsPodAdmin={viewerIsPodAdmin} />
          );
        case "run":
          return <RunView id={parsed.id} flowType={flowType} />;
        case "capability":
          return (
            <CapabilityView
              id={parsed.id}
              viewerIsPodAdmin={viewerIsPodAdmin}
            />
          );
        case "agent":
          return (
            <AgentView id={parsed.id} viewerIsPodAdmin={viewerIsPodAdmin} />
          );
        case "document":
          return <DocumentView id={parsed.id} />;
        case "channel":
          return <ChannelView id={parsed.id} />;
        case "track":
          return <TrackView id={parsed.id} />;
        case "skill":
          return <SkillView id={parsed.id} />;
        case "tool":
          return <ToolView id={parsed.id} />;
        case "cell":
          return <CellView id={parsed.id} />;
        case "project":
          return <ProjectView id={parsed.id} layer={layer} />;
      }
  }
}
