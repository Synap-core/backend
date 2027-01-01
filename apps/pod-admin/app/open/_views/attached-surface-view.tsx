"use client";

/**
 * `/open/<kind>/<id>?surface=<surfaceId>`: an object's page,
 * opened on ONE surface attached to it. The surface is read through the one
 * find door (`surfaces.forObject`, the reader's own floors) and drawn by its
 * body's own page here (a view by the view page, a document or HTML artifact
 * by the document page, a cell by the cell page), never re-drawn. That page's
 * header carries the way back: its trail starts at the object.
 *
 * A surface that is no longer attached, or that the reader cannot see, is
 * the thing that is missing, not the object: the page keeps the object's own
 * header (no "not found" mark on it), says the surface no longer exists here,
 * and its one action opens the object by name.
 */

import Link from "next/link";
import { Button } from "@heroui/react";
import type { SurfacesForObject } from "@synap-core/types/surfaces";
import { trpc } from "../../../lib/trpc";
import {
  useAnchorIdentity,
  type HostedAnchor,
} from "../../_lib/object/anchor-identity";
import { couldNotLoad, loadFailure } from "../../_lib/object/load-failure";
import type { ObjectCrumb } from "../../_lib/object/object-header";
import { openT } from "../copy";
import { OpenFailure, OpenLoading, OpenObject } from "../open-shell";
import { CellView } from "./cell-view";
import { DocumentView } from "./document-view";
import { ViewView } from "./view-view";

/**
 * The relations a `?surface=` link may open: a surface attached to the object,
 * the Home of a space, a project or a goal (the same attachment, listed as
 * `home`: the link the pod returns on setting one points at it), or a document filed as a session's output (the link the pod returns on
 * create points at it). The rest (`body`, `renders`, `exposed`...) are not
 * pages of their own here.
 */
const OPENABLE_RELATIONS: ReadonlySet<string> = new Set([
  "attached",
  "home",
  "session-output",
]);

export function AttachedSurfaceView({
  anchor,
  surfaceId,
}: {
  anchor: HostedAnchor;
  surfaceId: string;
}) {
  const t = openT();
  const query = trpc.surfaces.forObject.useQuery(
    { kind: anchor.kind, id: anchor.id },
    { retry: false }
  );
  const object = useAnchorIdentity(anchor);
  // Wait for the object's own name too, so the page never renames itself.
  if (query.isLoading || object.loading) return <OpenLoading />;
  const fail = loadFailure(query.error, "Surface");
  if (fail || !query.data) {
    return (
      <OpenFailure
        kind={anchor.kind}
        id={anchor.id}
        failure={fail ?? couldNotLoad("Surface")}
      />
    );
  }
  const back = `/open/${encodeURIComponent(anchor.kind)}/${encodeURIComponent(anchor.id)}`;
  const name = object.title ?? object.noun;
  const row = (query.data as SurfacesForObject).rows.find(
    (r) => OPENABLE_RELATIONS.has(r.relation) && r.id === surfaceId
  );
  if (!row) {
    // The object is here; the surface is what is missing. No state mark on
    // the object's header: a mark is read before the sentence.
    return (
      <OpenObject
        header={{
          kind: object.kind,
          profile: object.profile,
          noun: object.noun,
          title: name,
          summary: t("surfaces.missing"),
          primaryAction: (
            <Button
              as={Link}
              href={back}
              size="sm"
              radius="md"
              variant="flat"
              color="primary"
            >
              {t("surfaces.open", { title: name })}
            </Button>
          ),
        }}
      />
    );
  }
  // The one way back: the body page's own trail starts at the object.
  const breadcrumb: ObjectCrumb[] = [
    { label: name, href: back },
    { label: row.title.trim() || t("surfaces.untitled") },
  ];
  // `app`: a Home that is a website or an app is a link document.
  return row.body === "document" ||
    row.body === "html" ||
    row.body === "app" ? (
    <DocumentView id={row.id} breadcrumb={breadcrumb} />
  ) : row.body === "cell" && row.cellKey ? (
    <CellView id={row.cellKey} breadcrumb={breadcrumb} />
  ) : (
    <ViewView id={row.id} breadcrumb={breadcrumb} />
  );
}
