"use client";

/**
 * `/open/entity/:id` — one entity, read-only, through the shared skin.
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
 * picture its kind declares, a copy the pod holds) leads the page, drawn by
 * the one image door; when the body document IS that media it is not read
 * again as text.
 *
 * Its next step leads (`NextStepBlock`, the thing's next move from the same
 * `statusOf` read) when it needs the reader.
 *
 * The work on it (`WorkSection`, `statusOf` work): the sessions and runs on
 * it, a run that stopped early first with its Continue; omitted when none.
 *
 * `entities.get` re-checks access server-side; no admin role is involved.
 * The body document is read through `documents.get` on the viewer's own
 * floor: a body they cannot read says so, and shows nothing; a body that
 * failed to load says so with a retry. A stored HTML file (an uploaded
 * report) is a body that RUNS: its page in the isolated frame, its source a
 * toggle away (`content/html-frame`).
 *
 * Its detail (the fields and prose) is the entity-detail SLOT: when the one
 * renderer resolution picks a detail cell the pod can run (`RenderedObject`),
 * that cell draws it in the module frame; otherwise the planned fields below.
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
import { objectNextOf } from "@synap-core/types/units";
import { trpc } from "../../../lib/trpc";
import { FieldList } from "../../_lib/object/field-list";
import { MediaView } from "../../_lib/media/media-view";
import { mediaAlt } from "../../_lib/media/stored-media-model";
import { proseFields } from "../../_lib/object/field-rows";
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
import {
  entityPageMedia,
  entitySummary,
  redactSecretProperties,
} from "../open-model";
import { OpenFailure, OpenLoading, OpenObject } from "../open-shell";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import { ConnectedObjects } from "../../_lib/object/connected-objects";
import { useWorkRead, WorkSection } from "../../_lib/object/views/work-section";
import { NextStepBlock } from "../../_lib/object/next-step";
import { nextStepOf } from "../../_lib/object/next-step-model";
import { objectPage } from "../../_lib/object/content/markdown-model";
import { RulesAroundSection } from "../../_lib/object/views/rules-around-section";
import { OpenInAppLink } from "../../_lib/object/open-in-app-link";
import { RenderedObject } from "../../_lib/object/content/rendered-object";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { SurfacesSection } from "../../_lib/object/surfaces-section";
import { HistoryLine } from "../../_lib/object/history/history-line";

/** The slice of `entities.get({ includeProfile: true })` this page reads. */
type EntityPayload = {
  entity?: {
    id?: string;
    title?: string | null;
    type?: string | null;
    profileSlug?: string | null;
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
};

function roleSlugs(data: EntityPayload): string[] {
  const slugs = new Set<string>();
  for (const slug of data.entity?.facetSlugs ?? []) if (slug) slugs.add(slug);
  for (const row of data.facets ?? []) {
    const slug = row.profile?.slug;
    if (typeof slug === "string" && slug) slugs.add(slug);
  }
  return [...slugs];
}

export function EntityView({ id }: { id: string }) {
  const query = trpc.entities.get.useQuery({ id, includeProfile: true });
  useReauthOnUnauthorized(query.error);
  const payload = query.data as EntityPayload | undefined;
  const loaded = payload?.entity;
  const { media, bodyIsMedia } = loaded
    ? entityPageMedia({ ...loaded, id }, payload?.profile?.uiHints)
    : { media: null, bodyIsMedia: false };
  const body = useDocumentContent(bodyIsMedia ? null : loaded?.documentId);
  // The work section's read (one request) carries the thing's next move; a
  // failure of it is said there, once.
  const answer = useWorkRead(id).query.data?.[0];
  const next = answer
    ? objectNextOf(
        "entity",
        "nextMove" in answer ? { nextMove: answer.nextMove } : {}
      )
    : null;

  if (query.isLoading) return <OpenLoading label="Loading entity…" />;
  const data = query.data as EntityPayload | undefined;
  const fail = loadFailure(query.error, "Entity");
  if (fail || !data?.entity) {
    return (
      <OpenFailure
        kind="entity"
        id={id}
        failure={fail ?? couldNotLoad("Entity")}
      />
    );
  }

  const entity = data.entity;
  const title = entity.title?.trim() || "Untitled";
  // The header speaks as the entity's KIND (a task draws a task's icon and
  // noun); the profile's own name and icon win where it has them.
  const profileSlug =
    entity.profileSlug?.trim() ||
    entity.type?.trim() ||
    data.profile?.slug?.trim() ||
    "entity";
  const noun = data.profile?.displayName?.trim() || undefined;
  const summary = entitySummary(entity);
  const definitions = definitionsOf(data.effectiveProperties);
  const properties = entity.properties ?? {};
  const plan = planEntityFields({
    definitions,
    values: properties,
    header: { title },
  });
  const roles = roleSlugs(data);
  const prose = proseFields(plan);
  const proseKeys = prose.map((field) => field.key);
  // The summary's property, when it reads in full below, is not repeated
  // as the header's one line.
  const summaryShownBelow =
    summary.propertySlug !== null && proseKeys.includes(summary.propertySlug);
  const openInApp = <OpenInAppLink type="entity" id={id} />;
  const hasBody = Boolean(entity.documentId) && !bodyIsMedia;
  // With a body of its own, what it is connected to follows the body.
  const connected = (
    <ConnectedObjects
      key={id}
      entityId={id}
      kind={profileSlug}
      definitions={data.effectiveProperties}
    />
  );

  return (
    <OpenObject
      header={{
        kind: profileSlug,
        profile: data.profile
          ? { slug: profileSlug, uiHints: data.profile.uiHints }
          : null,
        noun,
        title,
        summary: summaryShownBelow ? null : summary.text,
        primaryAction: openInApp,
        // Its history, on the header's provenance line (it says "Updated …
        // by …", so the Updated fact it replaces is not drawn twice).
        provenance: (
          <HistoryLine
            key={id}
            subject={{ kind: "entity", id }}
            showAllHref={`/history?entity=${encodeURIComponent(id)}`}
          />
        ),
      }}
      advanced={{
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
      }}
    >
      <NextStepBlock
        step={nextStepOf({ kind: "entity", id }, next, "itsPage")}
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
        subject={{
          kind: "entity",
          slot: "entity-detail",
          entityId: id,
          profileSlug,
          ...(entity.systemData !== undefined
            ? { systemData: entity.systemData }
            : {}),
        }}
        workspaceId={entity.workspaceId ?? null}
        title={title}
        fallback={
          <>
            <FieldList
              plan={plan}
              omit={[
                ...proseKeys,
                ...(summary.propertySlug ? [summary.propertySlug] : []),
              ]}
            />
            {prose.map((field) => (
              <ContentBlock
                key={field.key}
                title={field.label}
                prepared={prepareContent(field.text, "markdown")}
                openInApp={openInApp}
              />
            ))}
          </>
        }
      />
      <RulesAroundSection thingId={id} />
      {hasBody && (
        <DocumentContentSection
          title="Content"
          content={body.content}
          openInApp={openInApp}
          onRetry={body.retry}
        />
      )}
      {/* The screens this record carries, after its own content and before
          what it is connected to: each opens its own page, or this page on
          it. Omitted when none. */}
      <SurfacesSection anchor={{ kind: "entity", id }} />
      {connected}
    </OpenObject>
  );
}
