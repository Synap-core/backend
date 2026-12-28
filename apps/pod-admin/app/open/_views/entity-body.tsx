"use client";

/**
 * One entity's BODY, drawn by its own page (`/open/entity/:id`, under its
 * header) and by an approved request that landed on it (`LiveObject`, the
 * request IS the entity now): one body, so the two never draw it apart.
 *
 * The fields are the SHARED plan (`planEntityFields`): status first, the 3–6
 * primary facts in view, the rest behind "More fields". Only DECLARED
 * properties are planned — with no schema nothing is dumped, so an undeclared
 * key holding a secret can never leak as a string — and `FieldList` never
 * draws a secret or a bare entity reference. Prose fields (rich text, the
 * plan's body prose) read in full as content instead of a folded row, and the
 * entity's body document follows them.
 *
 * The entity's media (`resolveEntityMedia`: the file it is, the cover or
 * picture its kind declares, a copy the pod holds) leads the body, drawn by
 * the one image door; when the body document IS that media it is not read
 * again as text.
 *
 * Its next step leads (`NextStepBlock`, the thing's next move from the same
 * `statusOf` read) when it needs the reader.
 *
 * The work on it (`WorkSection`, `statusOf` work): the sessions and runs on
 * it, a run that stopped early first with its Continue; omitted when none.
 *
 * The body document is read through `documents.get` on the viewer's own
 * floor: a body they cannot read says so, and shows nothing; a body that
 * failed to load says so with a retry. A stored HTML file (an uploaded
 * report) is a body that RUNS: its page in the isolated frame, its source a
 * toggle away (`content/html-frame`).
 *
 * Its detail (the fields and prose) is the entity-detail SLOT: when the one
 * renderer resolution picks a detail cell the pod can run (`RenderedObject`),
 * that cell draws it in the module frame; otherwise the planned fields below.
 * When it opens on a PAGE attached to it (an HTML page in its `detail` slot,
 * or its kind's attached page: `presentation.detail: attached-page`, a
 * design's variants), the page RUNS full width in the isolated frame
 * (`AttachedPageLook`), between its facts and its prose: the status and the
 * facts first, the page, then the long text.
 *
 * Its surfaces (`SurfacesSection`, `surfaces.forObject`): the views,
 * boards, documents, HTML artifacts and cells attached to it, each a door;
 * omitted when none.
 *
 * The rules around it (`RulesAroundSection`, `statusOf` reactions): a
 * roll-up that moves it, with its parts' "3 of 5 done", then the rules its
 * own moves set off; omitted when none.
 */

import { Chip } from "@heroui/react";
import { planEntityFields } from "@synap-core/types/property-render";
import { objectNextOf, type ObjectNext } from "@synap-core/types/units";
import { trpc } from "../../../lib/trpc";
import { FieldList } from "../../_lib/object/field-list";
import { MediaView } from "../../_lib/media/media-view";
import { mediaAlt } from "../../_lib/media/stored-media-model";
import { lifecycleStatusOf, proseFields } from "../../_lib/object/field-rows";
import {
  definitionsOf,
  type WirePropertyDef,
} from "../../_lib/object/property-definitions";
import {
  ContentBlock,
  DocumentContentSection,
} from "../../_lib/object/content/content-block";
import { prepareContent } from "../../_lib/object/content/markdown-model";
import { useDocumentContent } from "../../_lib/object/content/use-document-content";
import { entityPageMedia, entitySummary } from "../open-model";
import { ConnectedObjects } from "../../_lib/object/connected-objects";
import { MembersSection } from "../../_lib/object/members-section";
import { ServiceDoors } from "../../_lib/object/service-doors";
import { useWorkRead, WorkSection } from "../../_lib/object/views/work-section";
import { NextStepBlock } from "../../_lib/object/next-step";
import { nextStepOf } from "../../_lib/object/next-step-model";
import { objectPage } from "../../_lib/object/content/markdown-model";
import { RulesAroundSection } from "../../_lib/object/views/rules-around-section";
import {
  RenderedObject,
  type AttachedLookToDraw,
} from "../../_lib/object/content/rendered-object";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { SurfacesSection } from "../../_lib/object/surfaces-section";
import { FIT_PAGE } from "../../_lib/object/content/fit-height";
import type { StatusKind } from "../../(admin)/components/status-pill";

/** The slice of `entities.get({ includeProfile: true })` the page reads. */
export type EntityPayload = {
  entity?: {
    id?: string;
    title?: string | null;
    type?: string | null;
    profileSlug?: string | null;
    /** Its lifecycle status (the projected status column). */
    status?: string | null;
    preview?: string | null;
    description?: string | null;
    workspaceId?: string | null;
    /** The entity's body document, when it has one. */
    documentId?: string | null;
    properties?: Record<string, unknown> | null;
    /** Pod-held media copies live here (`systemData.media`). */
    systemData?: unknown;
    updatedAt?: Date | string | null;
    facetSlugs?: string[];
  };
  profile?: {
    slug?: string;
    displayName?: string;
    uiHints?: {
      icon?: string | null;
      color?: string | null;
      presentation?: unknown;
    } | null;
  };
  effectiveProperties?: WirePropertyDef[];
  facets?: Array<{ profile?: Record<string, unknown> }>;
  /** The services the record lives on (`url`: an http(s) address, when known). */
  externalLinks?: Array<{
    provider?: string;
    externalId?: string;
    url?: string | null;
  }>;
};

type LoadedEntity = NonNullable<EntityPayload["entity"]>;

/**
 * The record's page slot as the one resolution reads it: what its body
 * draws (`RenderedObject`) and its header's renderer switch shows.
 */
export function entityDetailSubject(
  id: string,
  profileSlug: string,
  entity: LoadedEntity
): RendererSubject {
  return {
    kind: "entity",
    slot: "entity-detail",
    entityId: id,
    profileSlug,
    ...(entity.systemData !== undefined
      ? { systemData: entity.systemData }
      : {}),
  };
}

/**
 * The entity's read and its next move's, started TOGETHER (independent reads
 * run together, `rules/read-performance`): the work read carries the next
 * move, and the body's `WorkSection` reads the same cached query.
 */
export function useEntityRead(id: string) {
  const query = trpc.entities.get.useQuery({ id, includeProfile: true });
  useReauthOnUnauthorized(query.error);
  // The work section's read (one request) carries the thing's next move; a
  // failure of it is said there, once.
  const answer = useWorkRead(id).query.data?.[0];
  const next = answer
    ? objectNextOf(
        "entity",
        "nextMove" in answer ? { nextMove: answer.nextMove } : {}
      )
    : null;
  return { query, data: query.data as EntityPayload | undefined, next };
}

function roleSlugs(data: EntityPayload): string[] {
  const slugs = new Set<string>();
  for (const slug of data.entity?.facetSlugs ?? []) if (slug) slugs.add(slug);
  for (const row of data.facets ?? []) {
    const slug = row.profile?.slug;
    if (typeof slug === "string" && slug) slugs.add(slug);
  }
  return [...slugs];
}

/**
 * What the header and the body both read off one entity: its name, its kind
 * (a task draws a task's icon and noun; the profile's own name and icon win
 * where it has them), its planned fields, and which of them read in full.
 */
export function entityPageOf(entity: LoadedEntity, data: EntityPayload) {
  const title = entity.title?.trim() || "Untitled";
  const profileSlug =
    entity.profileSlug?.trim() ||
    entity.type?.trim() ||
    data.profile?.slug?.trim() ||
    "entity";
  const summary = entitySummary(entity);
  const definitions = definitionsOf(data.effectiveProperties);
  const properties = entity.properties ?? {};
  const plan = planEntityFields({
    definitions,
    values: properties,
    header: { title },
  });
  const prose = proseFields(plan);
  const proseKeys = prose.map((field) => field.key);
  return {
    title,
    profileSlug,
    summary,
    definitions,
    properties,
    plan,
    prose,
    proseKeys,
    // The summary's property, when it reads in full below, is not repeated
    // as the header's one line.
    summaryShownBelow:
      summary.propertySlug !== null && proseKeys.includes(summary.propertySlug),
  };
}

/**
 * The record header's ONE status chip (page grammar §7): its lifecycle
 * status when the kind declares one and it holds a value, else the mark of
 * its next step ("Needs you"), else none. The body drawn under it is told
 * (`statusInHeader`), so neither the facts nor the next step repeat it.
 */
export function entityHeaderStatus(
  plan: ReturnType<typeof entityPageOf>["plan"],
  id: string,
  next: ObjectNext | null
): { kind: StatusKind; label: string } | null {
  return (
    lifecycleStatusOf(plan)?.pill ??
    nextStepOf({ kind: "entity", id }, next, "itsPage")?.pill ??
    null
  );
}

/**
 * The document a record's page opens on, when its attached look is a page
 * this body runs (an HTML page or a document); null for any other surface (a
 * view or a board keeps the record's fields, and its own page is a door).
 */
export function attachedPageId(look: AttachedLookToDraw): string | null {
  return look.surface.type === "document" &&
    (look.body === "html" || look.body === "document")
    ? look.surface.id
    : null;
}

/**
 * The page a record opens on, read on the viewer's own floor and RUN in the
 * isolated frame (`DocumentContentSection`: Page by default, Source a toggle
 * away, Full size). A page the reader cannot see, or that failed to load,
 * says so with a retry: never an empty box.
 */
function AttachedPageLook({
  documentId,
  title,
}: {
  documentId: string;
  title: string;
}) {
  const page = useDocumentContent(documentId);
  return (
    <DocumentContentSection
      title={title}
      content={page.content}
      onRetry={page.retry}
      // The whole design, never cut under a scroll of its own: the frame
      // takes the page's height (founder review e870b7f6).
      fit={FIT_PAGE}
    />
  );
}

/**
 * The body document this record's page reads as text (its "Content"), or
 * null: none, or its body IS its media (a file, a picture). What the
 * header's Share copies (Download a copy), so the two never disagree.
 */
export function entityBodyDocumentId(
  id: string,
  entity: LoadedEntity,
  data: EntityPayload
): string | null {
  if (!entity.documentId) return null;
  const { bodyIsMedia } = entityPageMedia(
    { ...entity, id },
    data.profile?.uiHints
  );
  return bodyIsMedia ? null : entity.documentId;
}

/**
 * The record's own look with no page around it: its planned fields, then
 * the fields that read in full. What stands in for an entity's PAGE cell
 * that does not draw it or cannot run (`EntityView`), as the fields stand
 * in for any detail cell in `EntityBody`.
 */
export function EntityOwnLook({
  entity,
  data,
}: {
  entity: LoadedEntity;
  data: EntityPayload;
}) {
  const { plan, prose, proseKeys } = entityPageOf(entity, data);
  return (
    <>
      <FieldList plan={plan} omit={proseKeys} />
      {prose.map((field) => (
        <ContentBlock
          key={field.key}
          title={field.label}
          prepared={prepareContent(field.text, "markdown")}
        />
      ))}
    </>
  );
}

export function EntityBody({
  id,
  entity,
  data,
  next,
  statusInHeader = false,
}: {
  id: string;
  entity: LoadedEntity;
  data: EntityPayload;
  next: ObjectNext | null;
  /**
   * The page's header carries the record's ONE status chip
   * (`entityHeaderStatus`): its status row leaves the facts, and the next
   * step draws no second mark.
   */
  statusInHeader?: boolean;
}) {
  const { media } = entityPageMedia({ ...entity, id }, data.profile?.uiHints);
  const bodyDocumentId = entityBodyDocumentId(id, entity, data);
  const body = useDocumentContent(bodyDocumentId);
  const { title, profileSlug, summary, plan, prose, proseKeys, properties } =
    entityPageOf(entity, data);
  const roles = roleSlugs(data);
  const hasBody = bodyDocumentId !== null;
  const headerStatus = statusInHeader ? lifecycleStatusOf(plan) : null;
  const facts = (
    <FieldList
      plan={plan}
      omit={[
        ...proseKeys,
        ...(summary.propertySlug ? [summary.propertySlug] : []),
        ...(headerStatus ? [headerStatus.slug] : []),
      ]}
    />
  );
  const proseBlocks = prose.map((field) => (
    <ContentBlock
      key={field.key}
      title={field.label}
      prepared={prepareContent(field.text, "markdown")}
    />
  ));

  return (
    <>
      <NextStepBlock
        step={nextStepOf(
          { kind: "entity", id, profileSlug, status: entity.status ?? null },
          next,
          "itsPage"
        )}
        mark={!statusInHeader}
      />
      {media && (
        <MediaView
          media={media}
          alt={mediaAlt(entity.title, properties)}
          size="full"
          viaEntityId={id}
        />
      )}
      {roles.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {roles.map((slug) => (
            <Chip
              key={slug}
              size="sm"
              variant="flat"
              className="text-foreground/65"
            >
              {slug}
            </Chip>
          ))}
        </div>
      )}
      {/* The services it lives on, each a door; nothing when none. */}
      <ServiceDoors links={data.externalLinks} />
      {/* Work waiting on the reader leads the fields; omitted when none. */}
      <WorkSection
        subjectId={id}
        self={false}
        sessionHref={(sid) => objectPage("session", sid)}
      />
      {/* The entity-detail slot: a detail cell the one resolution picks
          (its own override, its kind's binding, the bundle's default) draws
          the record's fields; else the console's own field list. */}
      <RenderedObject
        subject={entityDetailSubject(id, profileSlug, entity)}
        workspaceId={entity.workspaceId ?? null}
        title={title}
        fallback={
          <>
            {facts}
            {proseBlocks}
          </>
        }
        attachedLook={(look) =>
          attachedPageId(look) ? (
            <>
              {facts}
              <AttachedPageLook
                documentId={attachedPageId(look)!}
                title={look.title ?? title}
              />
              {proseBlocks}
            </>
          ) : null
        }
      />
      <RulesAroundSection thingId={id} />
      {hasBody && (
        <DocumentContentSection
          title="Content"
          content={body.content}
          onRetry={body.retry}
        />
      )}
      {/* The screens this record carries, after its own content and before
          what it is connected to: each opens its own page, or this page on
          it. Omitted when none. */}
      <SurfacesSection anchor={{ kind: "entity", id }} />
      {/* What a service lists inside it, in order; omitted when none. */}
      <MembersSection key={`members:${id}`} entityId={id} />
      {/* With a body of its own, what it is connected to follows the body. */}
      <ConnectedObjects
        key={id}
        entityId={id}
        kind={profileSlug}
        definitions={data.effectiveProperties}
      />
    </>
  );
}
