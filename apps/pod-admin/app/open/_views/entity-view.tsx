"use client";

/**
 * `/open/entity/:id` — one entity, read-only, through the shared skin.
 *
 * Its header speaks as the entity's kind; its BODY (next step, media, work,
 * the fields or the kind's detail cell, rules, body document, surfaces, what
 * it is connected to) is the one entity body (`entity-body.tsx`), the one an
 * approved request that landed on it draws too.
 *
 * `entities.get` re-checks access server-side; no admin role is involved.
 */

import { redactSecretProperties } from "../open-model";
import { OpenFailure, OpenLoading, OpenObject } from "../open-shell";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import { OpenInAppLink } from "../../_lib/object/open-in-app-link";
import { HistoryLine } from "../../_lib/object/history/history-line";
import { EntityBody, entityPageOf, useEntityRead } from "./entity-body";

export function EntityView({ id }: { id: string }) {
  const { query, data, next } = useEntityRead(id);

  if (query.isLoading) return <OpenLoading label="Loading entity…" />;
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
  const { title, profileSlug, summary, summaryShownBelow, definitions } =
    entityPageOf(entity, data);
  const noun = data.profile?.displayName?.trim() || undefined;
  const properties = entity.properties ?? {};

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
        primaryAction: <OpenInAppLink type="entity" id={id} />,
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
      <EntityBody id={id} entity={entity} data={data} next={next} />
    </OpenObject>
  );
}
