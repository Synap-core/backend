"use client";

/**
 * An object's OWN page opens first (founder, 30 Dec 2026): when a look is
 * attached to the object, its page is its name and that look, whole.
 * Everything the basic page holds (its state and acts, facts, needs, who may
 * use it, ids, the danger zone) is behind ONE "Details" button, in the side
 * sheet every other detail of the console opens in (`DetailDrawer`). With no
 * look of its own, the page is the basic page, unchanged.
 *
 * Having such a look is the only signal (`own-page-model.ts`): nothing to set,
 * nothing for the author of a cell to declare. What stays in sight above the
 * look is what stops the object from working (`blocked`).
 *
 * A cell that cannot be drawn gives way to the basic page, with one line and
 * Try again. A view or a page that cannot be read says so in its own place
 * with its own Try again; Details still holds the rest.
 */

import { Button } from "@heroui/react";
import { TriangleAlert } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import { DetailDrawer } from "../../../(admin)/components/detail-drawer";
import { HomePage, HomeView } from "../../scope-home/scope-home";
import { FillGrowsContext } from "../content/fill-height";
import {
  CellByKey,
  frameAnchorIdentity,
  subjectFrameAnchor,
} from "../content/rendered-object";
import {
  effectiveRenderersInput,
  framePackOf,
  readRenderersStatus,
} from "../content/use-object-renderer";
import { en, fr } from "../details-copy";
import { ObjectPage, type ObjectPageProps } from "../object-page";
import type { ObjectFrame } from "./object-frame";
import { ownLookOf } from "./own-page-model";

const CATALOGS = { en, fr };

export function ObjectOwnPage({
  frame,
  subject,
  workspaceId,
  loading,
  blocked,
  hostSelects,
  page,
}: {
  frame: ObjectFrame;
  subject: RendererSubject;
  workspaceId: string | null;
  /** The frame's loading words, while it is not known which page this is. */
  loading: string;
  /** What stops the object from working, in one line; null when nothing does. */
  blocked: string | null;
  /** `RenderedObject`'s: the page shows the step selected on a flow. */
  hostSelects?: boolean;
  /**
   * The basic page. `plain`: with the body the page draws by itself, never a
   * renderer's (the look is drawn already, or could not be).
   */
  page: (plain: boolean) => ObjectPageProps;
}) {
  const t = useT(CATALOGS);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const read = trpc.profiles.getEffectiveRenderers.useQuery(
    effectiveRenderersInput(subject, { workspaceId }),
    { retry: false }
  );
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const look = ownLookOf({
    data: read.data,
    error: read.error,
    // Waited for once. The basic page reads it again when it mounts: waiting
    // again on a failed read would take that page away, for ever.
    isLoading: read.isLoading && !read.errorUpdateCount,
  });

  // A pack's cell runs on its own pack's parts, which the status names.
  const packUnread =
    look.state === "cell" &&
    look.cellKey.startsWith("cell:") &&
    status.isLoading &&
    !status.errorUpdateCount;
  if (look.state === "loading" || packUnread) return frame.loading(loading);
  if (look.state === "none") return frame.object(page(false));
  if (look.state === "unshown" || failed) {
    const basic = page(true);
    return frame.object({
      ...basic,
      children: (
        <div className="flex flex-col gap-3">
          <p role="status" className="type-meta text-foreground/65">
            {t("ownPage.failed")}
            {failed && (
              <>
                {" "}
                <button
                  type="button"
                  onClick={() => setFailed(false)}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {t("ownPage.retry")}
                </button>
              </>
            )}
          </p>
          {basic.children}
        </div>
      ),
    });
  }

  const { header, ...rest } = page(true);
  const { title } = header;
  const giveUp = <OnShown run={() => setFailed(true)} />;
  const bundleSlug =
    look.state === "cell"
      ? framePackOf(readRenderersStatus(status.data), look.cellKey)
      : undefined;
  return (
    <>
      {frame.object({
        wide: true,
        header: {
          kind: header.kind,
          title,
          breadcrumb: header.breadcrumb,
          overflow: (
            <Button
              size="sm"
              variant="light"
              radius="md"
              aria-haspopup="dialog"
              onPress={() => setOpen(true)}
            >
              {t("details.title")}
            </Button>
          ),
        },
        children: (
          <div className="flex flex-col gap-3" data-own-page="">
            {blocked && (
              <button
                type="button"
                onClick={() => setOpen(true)}
                className="flex items-center gap-2 self-start text-left type-caption text-foreground underline-offset-4 hover:underline"
                data-own-page-blocked=""
              >
                <TriangleAlert
                  aria-hidden
                  className="h-4 w-4 shrink-0 text-status-stale"
                />
                {blocked}
              </button>
            )}
            {/* Read by scrolling the page, never a box inside it. */}
            <FillGrowsContext.Provider value={true}>
              {look.state === "cell" ? (
                <CellByKey
                  key={look.cellKey}
                  cellKey={look.cellKey}
                  identity={frameAnchorIdentity(
                    subjectFrameAnchor(subject),
                    hostSelects
                  )}
                  workspaceId={workspaceId}
                  title={title}
                  fill
                  bare
                  fallback={giveUp}
                  {...(bundleSlug ? { bundleSlug } : {})}
                />
              ) : look.surface.type === "view" ? (
                <HomeView
                  viewId={look.surface.id}
                  title={look.title}
                  scope={{ workspaceId }}
                />
              ) : (
                <HomePage documentId={look.surface.id} title={look.title} />
              )}
            </FillGrowsContext.Provider>
          </div>
        ),
      })}
      <DetailDrawer
        isOpen={open}
        onClose={() => setOpen(false)}
        title={t("details.title")}
        size="lg"
      >
        <ObjectPage
          {...rest}
          header={{ ...header, breadcrumb: undefined }}
          factColumns={2}
          // The sheet is "Details" already: its last row says what it holds.
          advanced={
            rest.advanced && {
              ...rest.advanced,
              title: t("details.technical"),
            }
          }
        />
      </DetailDrawer>
    </>
  );
}

/** Stands where the look would be: shown, the look could not be. */
function OnShown({ run }: { run: () => void }): ReactNode {
  useEffect(() => run());
  return null;
}
