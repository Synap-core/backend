"use client";

/**
 * `/open/view/:id` — a saved view. A renderer chosen for this very view is its
 * page and takes the whole view, with no bar (`ObjectVersions`). What follows
 * is its normal version. When the installed bundle draws its type (the one
 * resolution in `RenderedObject`), the view itself runs in
 * the full-window reader (`OpenReader`, View template: fill): a slim bar with
 * its title, Share and ⋯ (its facts and Advanced), and the
 * module frame filling the rest of the window. Otherwise this
 * page says which view it is, and that it is not drawn here, in ONE card; a
 * pod admin also reads there, in one line, that the renderers are not on
 * this pod. `views.get` re-checks access server-side; the frame reads through
 * the same floored doors.
 *
 * A drawing that fails (its code, the shared parts, a frame that never
 * starts or stops) stays in the reader: `drawn` is what the resolution
 * picked, so the layout does not jump when a frame fails late. The failure
 * names its step and stands ALONE: Try again and "Show the basic look"
 * (`failureAlone`), never the card that names the view under it. A cell that
 * declines this view draws that card alone, never a failure; so does the
 * basic look, which says the person chose it.
 *
 * A BOARD's waiting changes (plan b24e4f1a, Track 1 slice 1): a whiteboard
 * request (`update_shapes`, `delete_shapes`) targets the board's document,
 * and opens here (`proposalOpenPath`: `/open/view/<viewId>?change=<id>`).
 * The page holds the changes waiting on its board's document
 * (`useProposedChanges`) and draws their door (`ProposedChangesDoor`): the
 * chip above the board, and the change opened in place of it, drawn ON the
 * board by its renderer cell (`ProposedBoardRendered`), decided whole by the
 * page's bar. Any other view holds none: nothing is read for it.
 *
 * BESIDE a page (`frame`, the beside panel): the same drawing, under the
 * view's name alone. Its renderer switch, Share, facts and Advanced are its
 * page's, one step away (the panel's "Open as a page").
 */

import { humanizeToken } from "@synap-core/types/vocabulary";
import { viewBindingRender } from "@synap-core/types/renderer-resolution";
import { trpc } from "../../../lib/trpc";
import { formatRelative } from "../../../lib/format";
import { shortDescription } from "../../_lib/object/object-summaries";
import {
  OPEN_FRAME,
  OpenFailure,
  OpenLoading,
  OpenObject,
} from "../open-shell";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import type { ObjectCrumb } from "../../_lib/object/object-header";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";
import { ObjectVersions } from "../../_lib/object/views/object-versions";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { StopNote } from "../../(admin)/components/stop-note";
import { openT } from "../copy";
import { describeView, viewKind } from "./view-summary";
import { ViewPipelineSnapshot } from "./view-pipeline-snapshot";
import {
  RenderedObject,
  useDrawsCell,
} from "../../_lib/object/content/rendered-object";
import { frameT } from "../../_lib/object/content/frame-copy";
import { RendererSwitch } from "../../_lib/object/content/renderer-switch";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { readerLayout } from "../reader-model";
import {
  ProposedChangesDoor,
  useProposedChanges,
} from "../../_lib/object/proposed/proposed-changes";

/** Canvas lenses have no prose description worth showing on the web. */
const CANVAS_VIEW_TYPES = new Set(["whiteboard", "mindmap"]);

type ViewPayload = {
  view?: {
    id?: string;
    name?: string | null;
    type?: string | null;
    description?: string | null;
    workspaceId?: string | null;
    updatedAt?: Date | string | null;
    config?: unknown;
    /** A canvas view's own document: its live room (`whiteboard-<id>`). */
    documentId?: string | null;
  };
};

export function ViewView({
  id,
  breadcrumb,
  frame,
}: {
  id: string;
  /** The trail back, when this view opened on an object (`?surface=`). */
  breadcrumb?: ObjectCrumb[];
  /** Where it draws; absent: its own page (the reader, or the card). */
  frame?: ObjectFrame;
}) {
  const query = trpc.views.get.useQuery({ id });
  useReauthOnUnauthorized(query.error);
  const loaded = (query.data as ViewPayload | undefined)?.view;
  const subject = {
    kind: "view" as const,
    viewId: loaded?.id ?? id,
    viewType: loaded?.type?.trim() ?? "",
    // Its bound renderer, read by the resolution only (flat
    // `config.rendererRef`, as the desktop writes it, else `config.render`).
    render: viewBindingRender(loaded?.config),
  };
  // Whether a renderer draws it decides what sits around the drawing.
  const drawn = useDrawsCell(subject, loaded?.workspaceId ?? null);
  const isPodAdmin = useConsoleRole() === "admin";
  // A board's requests target its DOCUMENT: the changes waiting on it.
  const boardDocumentId =
    loaded?.type === "whiteboard" ? (loaded.documentId ?? "") : "";
  const proposed = useProposedChanges(boardDocumentId, {
    enabled: boardDocumentId.length > 0,
    onLanded: () => void query.refetch(),
    ownAddress: !frame,
  });

  if (query.isLoading)
    return frame ? (
      frame.loading("Loading view…")
    ) : (
      <OpenLoading label="Loading view…" />
    );
  const data = query.data as ViewPayload | undefined;
  const fail = loadFailure(query.error, "View");
  if (fail || !data?.view) {
    if (frame)
      return frame.failure({
        kind: "view",
        id,
        failure: fail ?? couldNotLoad("View"),
      });
    return (
      <OpenFailure
        kind="view"
        id={id}
        failure={fail ?? couldNotLoad("View")}
        breadcrumb={breadcrumb}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  const view = data.view;
  const t = openT();
  const lens = view.type?.trim() || null;
  const canvas = lens ? CANVAS_VIEW_TYPES.has(lens) : false;
  // A written description wins; a generated view has none, so the page says
  // what the view is from its own layout and config (never an empty card).
  const written = canvas ? null : shortDescription(view.description);
  // Only a pipeline gets a snapshot: its content is a kind's declared flow,
  // which `flow.of` reads. Every other layout is named, never half-drawn.
  const snapshotKind = lens === "pipeline" ? viewKind(view.config) : null;
  const title = view.name?.trim() || t("view.untitled");
  const identity = (notInstalled: boolean, basic: boolean) => (
    <div className="flex flex-col gap-4">
      {snapshotKind && (
        <ViewPipelineSnapshot
          kind={snapshotKind}
          workspaceId={view.workspaceId ?? null}
        />
      )}
      <StopNote
        title={t("view.handoff.title")}
        body={
          snapshotKind
            ? t("view.handoff.bodySnapshot")
            : basic
              ? t("view.handoff.bodyBasic")
              : t("view.handoff.body")
        }
        {...(notInstalled && isPodAdmin
          ? { note: frameT()("renderer.notInstalled") }
          : {})}
      />
    </div>
  );
  const body = (
    <ProposedChangesDoor changes={proposed}>
      <RenderedObject
        subject={subject}
        workspaceId={view.workspaceId ?? null}
        title={title}
        fill
        fallback={({ notInstalled, basic }) => identity(notInstalled, basic)}
        // A failed draw: its failure, Try again and the basic look only.
        failureAlone
        // A canvas's live room is its OWN document, read from the pod with
        // the view: a cell that declares `document.room` joins it through
        // the page, never by naming it.
        roomDocumentId={canvas ? (view.documentId ?? null) : null}
      />
    </ProposedChangesDoor>
  );
  const summary = written ?? describeView(view, t);
  if (frame)
    return frame.object({
      // Drawn, the view says what it is; not drawn, its sentence does.
      header: { kind: "view", title, ...(drawn ? {} : { summary }) },
      children: body,
    });
  const normal = (
    <OpenObject
      width="auto"
      // Drawn by a renderer: the view reads in the whole window, full width
      // (`readerLayout`); not drawn, it keeps its card.
      reader={readerLayout("view", { drawn })}
      shareSubject={{ resourceType: "view", resourceId: view.id ?? id }}
      header={{
        kind: "view",
        title,
        breadcrumb,
        summary,
        // The renderer drawing it, and the door to pick another (absent
        // when nothing can draw it here).
        secondaryActions: (
          <RendererSwitch
            subject={subject}
            workspaceId={view.workspaceId ?? null}
            viewConfig={view.config}
          />
        ),
      }}
      facts={[
        ...(lens ? [{ label: "Layout", value: humanizeToken(lens) }] : []),
        ...(view.updatedAt
          ? [{ label: "Updated", value: formatRelative(view.updatedAt) }]
          : []),
      ]}
      advanced={{
        ids: [
          { label: "View id", value: view.id ?? id },
          ...(view.workspaceId
            ? [{ label: "Space id", value: view.workspaceId }]
            : []),
        ],
      }}
    >
      {body}
    </OpenObject>
  );
  // A renderer chosen for this view (not its type's default) is its page.
  return (
    <ObjectVersions
      frame={OPEN_FRAME}
      kind="view"
      id={id}
      title={title}
      subject={subject}
      workspaceId={view.workspaceId ?? null}
      loading="Loading view…"
      roomDocumentId={canvas ? (view.documentId ?? null) : null}
      pickLook={(button) => (
        <RendererSwitch
          subject={subject}
          workspaceId={view.workspaceId ?? null}
          viewConfig={view.config}
          placement="menu"
          button={button}
        />
      )}
    >
      {normal}
    </ObjectVersions>
  );
}
