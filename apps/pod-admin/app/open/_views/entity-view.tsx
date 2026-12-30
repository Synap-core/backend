"use client";

/**
 * `/open/entity/:id` — one entity, read-only, through the shared skin.
 *
 * Its header speaks as the entity's kind; its BODY (next step, media, work,
 * the fields or the kind's detail cell, rules, body document, surfaces, what
 * it is connected to) is the one entity body (`entity-body.tsx`), the one an
 * approved request that landed on it draws too.
 *
 * Its header (page grammar §5, §7): ONE status chip (`entityHeaderStatus`:
 * the lifecycle status, else the next step's mark) and the ⋯ menu, which holds the renderer choice (`RendererSwitch`
 * `placement="menu"`), never a header chip.
 *
 * The changes waiting on it (wave 7 slice 4): the history line's chip opens
 * the oldest IN PLACE of the body, decided there through the request's own
 * body and bar (`proposed-changes.tsx`); once decided, the entity is read
 * again and one line says it. A request decided earlier, reached by its
 * address, draws nothing above the entity: the history line holds it.
 *
 * `entities.get` re-checks access server-side; no admin role is involved.
 *
 * WHERE it draws is its `frame` (`ObjectFrame`): the receiver card on
 * `/open` (`ENTITY_OPEN_FRAME`), or the beside panel (`BESIDE_FRAME`).
 *
 * A record drawn by a cell that IS its page (frame contract 37: the cell its
 * page slot resolves to declares `presentation: page`, read through
 * `cellPresentation`; founder, 16 Dec 2026) is placed by `frame.page`: no
 * object page around it (no header, history line, renderer switch, body
 * sections or Advanced), the cell draws the record's page and the frame
 * keeps only its window controls. Until the renderer is resolved the record
 * draws as always (its own content is complete without a renderer); a cell
 * that declares anything else is drawn inside the page, as before.
 *
 * A page CHOSEN for the record or its kind takes the whole view, and all of
 * the above is its normal version, one button away (`ObjectVersions`).
 */

import { redactSecretProperties } from "../open-model";
import { OPEN_FRAME, OpenObject } from "../open-shell";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";
import { ObjectVersions } from "../../_lib/object/views/object-versions";
import { nextStepOf } from "../../_lib/object/next-step-model";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import { HistoryLine } from "../../_lib/object/history/history-line";
import {
  ProposedChangesDoor,
  useProposedChanges,
} from "../../_lib/object/proposed/proposed-changes";
import { RendererSwitch } from "../../_lib/object/content/renderer-switch";
import { ShareMenu } from "../../_lib/object/share/share-menu";
import { objectPage } from "../../_lib/object/content/markdown-model";
import { useDrawnRenderer } from "../../_lib/object/content/renderer-pick";
import { framePackOf } from "../../_lib/object/content/use-object-renderer";
import {
  BasicLookDoor,
  CellByKey,
} from "../../_lib/object/content/rendered-object";
import {
  WithCellPresentation,
  drawnCellKeyOf,
  isPageCell,
} from "../../_lib/object/content/page-cell-read";
import {
  EntityBody,
  EntityOwnLook,
  entityBodyDocumentId,
  entityDetailSubject,
  entityHeaderStatus,
  entityPageOf,
  useEntityRead,
  type EntityPayload,
} from "./entity-body";
import type { ObjectNext } from "@synap-core/types/units";

/**
 * The receiver card, as this page always drew in it: at the card's own
 * width whatever the entity's kind (`OPEN_FRAME` widens a document kind).
 */
const ENTITY_OPEN_FRAME: ObjectFrame = {
  ...OPEN_FRAME,
  object: (props) => <OpenObject {...props} />,
};

export function EntityView({
  id,
  frame = ENTITY_OPEN_FRAME,
}: {
  id: string;
  frame?: ObjectFrame;
}) {
  const { query, data, next } = useEntityRead(id);
  const proposed = useProposedChanges(id, {
    onLanded: () => void query.refetch(),
    // Its header holds the history line: a request decided earlier is that
    // line's entry, nothing is drawn above the entity.
    historyLine: true,
  });

  if (query.isLoading) return frame.loading("Loading entity…");
  const fail = loadFailure(query.error, "Entity");
  if (fail || !data?.entity) {
    return frame.failure({
      kind: "entity",
      id,
      failure: fail ?? couldNotLoad("Entity"),
    });
  }

  const loaded: LoadedEntityProps = {
    id,
    frame,
    entity: data.entity,
    data,
    next,
    proposed,
  };
  // Only a frame that can place a page cell asks which cell draws it.
  if (!frame.page) return entityObjectView(loaded);
  const { title, profileSlug } = entityPageOf(data.entity, data);
  return (
    <ObjectVersions
      frame={frame}
      kind="entity"
      id={id}
      title={title}
      subject={entityDetailSubject(id, profileSlug, data.entity)}
      workspaceId={data.entity.workspaceId ?? null}
      loading="Loading entity…"
      mark={
        nextStepOf({ kind: "entity", id }, next, "itsPage")?.pill?.label ?? null
      }
    >
      <EntityPageOrObject {...loaded} />
    </ObjectVersions>
  );
}

interface LoadedEntityProps {
  id: string;
  frame: ObjectFrame;
  entity: NonNullable<EntityPayload["entity"]>;
  data: EntityPayload;
  next: ObjectNext | null;
  proposed: ReturnType<typeof useProposedChanges>;
}

/** The record's object page in its frame: header, body, Advanced. */
function entityObjectView({
  id,
  frame,
  entity,
  data,
  next,
  proposed,
}: LoadedEntityProps) {
  const { title, profileSlug, summary, summaryShownBelow, definitions, plan } =
    entityPageOf(entity, data);
  const noun = data.profile?.displayName?.trim() || undefined;
  const properties = entity.properties ?? {};
  const bodyDocumentId = entityBodyDocumentId(id, entity, data);
  return frame.object({
    header: {
      kind: profileSlug,
      profile: data.profile
        ? { slug: profileSlug, uiHints: data.profile.uiHints }
        : null,
      noun,
      title,
      summary: summaryShownBelow ? null : summary.text,
      status: entityHeaderStatus(plan, id, next),
      // A record has no header primary. Share, where Export was: when it
      // has a body document (its "Content"), its link (the entity's own
      // page, also from the beside panel) and a copy of that body.
      secondaryActions: bodyDocumentId ? (
        <ShareMenu
          documentId={bodyDocumentId}
          path={objectPage("entity", id)}
        />
      ) : undefined,
      // The renderer drawing its page, and the door to pick another or
      // its fields, as the ⋯ menu (absent when no renderer can draw it).
      overflow: (
        <RendererSwitch
          subject={entityDetailSubject(id, profileSlug, entity)}
          workspaceId={entity.workspaceId ?? null}
          placement="menu"
        />
      ),
      // Its history, on the header's provenance line (it says "Updated …
      // by …", so the Updated fact it replaces is not drawn twice).
      provenance: (
        <HistoryLine
          key={id}
          subject={{ kind: "entity", id }}
          showAllHref={`/history?entity=${encodeURIComponent(id)}`}
          proposed={proposed}
        />
      ),
    },
    advanced: {
      ids: [
        { label: "Entity id", value: entity.id ?? id },
        ...(entity.workspaceId
          ? [{ label: "Space id", value: entity.workspaceId }]
          : []),
      ],
      raw: {
        ...entity,
        properties: redactSecretProperties(properties, definitions),
      },
    },
    children: (
      <ProposedChangesDoor changes={proposed} chip={false}>
        <EntityBody
          id={id}
          entity={entity}
          data={data}
          next={next}
          statusInHeader
        />
      </ProposedChangesDoor>
    ),
  });
}

/**
 * The record in a frame that can place a page cell: the cell its page slot
 * resolves to, when that cell declares `page`; else its object page.
 */
function EntityPageOrObject(props: LoadedEntityProps) {
  const { id, frame, entity, data } = props;
  const { title, profileSlug } = entityPageOf(entity, data);
  const subject = entityDetailSubject(id, profileSlug, entity);
  const workspaceId = entity.workspaceId ?? null;
  // The cell that draws its page slot (the same reads `RenderedObject` makes).
  const { state, drawn } = useDrawnRenderer(subject, { workspaceId });
  const cellKey = drawnCellKeyOf(state, drawn);
  const page = frame.page;
  const objectView = () => entityObjectView(props);

  if (!page || !cellKey || state.state !== "resolved") return objectView();
  const bundleSlug = framePackOf(state.status, cellKey);
  return (
    <WithCellPresentation cellKey={cellKey}>
      {(read) =>
        isPageCell(read)
          ? page({
              kind: "entity",
              id,
              title,
              cell: (place) => (
                <CellByKey
                  key={cellKey}
                  cellKey={cellKey}
                  identity={{ entityId: id, profileSlug }}
                  workspaceId={workspaceId}
                  title={title}
                  fill
                  page={place}
                  subject="entity"
                  basicDoor={<BasicLookDoor subject={subject} />}
                  fallback={
                    <div className="flex flex-col gap-4 px-4 pb-4 pt-12">
                      <EntityOwnLook entity={entity} data={data} />
                    </div>
                  }
                  {...(bundleSlug ? { bundleSlug } : {})}
                />
              ),
            })
          : objectView()
      }
    </WithCellPresentation>
  );
}
