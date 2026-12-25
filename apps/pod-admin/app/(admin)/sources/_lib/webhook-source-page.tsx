"use client";

/**
 * The page of ONE webhook source (`/sources/<id>` of a `webhook_subscription`
 * row, slice U2): an outside service posts signed events to its address. An
 * Object page, column + rail, in the frame the connection page uses:
 *
 *   header   name, ONE state chip, one sentence, ⋯ (Rotate secret, Pause /
 *            Resume, Remove: the server's `actions`, through `controlsOf`)
 *   body     what came in (`WebhookDeliveries`): one mark per delivery
 *   rail     the address to post to (copy), the space and the last delivery
 *            (a new secret is shown once, after Rotate)
 *
 * No "Bring in again": a push source brings nothing in by itself. The doors
 * are the pod admin's (`integrations.admin*`); another member reads the page
 * and is told so.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  addToast,
} from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { formatRelative, readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useConsoleRole } from "../../components/side-nav-role";
import { ConfirmModal } from "../../components/confirm-modal";
import { ObjectPage } from "../../../_lib/object/object-page";
import { FactsGrid } from "../../../_lib/object/facts-grid";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import { ConnectionMenu } from "../../../_lib/connections/connection-menu";
import {
  controlsOf,
  type ConnectionAction,
} from "../../../_lib/connections/connection-model";
import { PageShell } from "../../components/page-header";
import { LabeledSnippet, SaveOnceBanner } from "./connection-guides";
import type { Crumb } from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { toneOfState, type CardState } from "./source-list-model";
import { WebhookDeliveries } from "./webhook-deliveries";
import { WEBHOOK_SOURCE_CATALOGS } from "./webhook-source-copy";

/** The row of `connectors.sources` this page reads. */
export interface WebhookSourceRow {
  id: string;
  name: string;
  binding: string | null;
  workspaceId: string | null;
  state: CardState;
  intakes: readonly { lastArrivalAt: string | null }[];
}

export function WebhookSourcePage({
  row,
  actions,
  spaceName,
  serviceCrumb,
  extras,
  service = null,
}: {
  row: WebhookSourceRow;
  /** The service the hook is marked as (`connectors.connection` → `inboundService`). */
  service?: "github" | null;
  /** The moves the server offers this caller (`connectors.connection`). */
  actions: readonly ConnectionAction[];
  /** The connection page's shared sections (last used, what uses it). */
  extras?: ReactNode;
  /** The service step of the breadcrumb; null = it names no service. */
  serviceCrumb: Crumb | null;
  /** The space's name; null = not read (the page shows the pod, never an id). */
  spaceName: string | null;
}) {
  const t = useT(WEBHOOK_SOURCE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const isAdmin = useConsoleRole() === "admin";
  const workspaceId = row.workspaceId;
  const canAct = isAdmin && !!workspaceId;
  const spaceHref = workspaceId ? objectPage("workspace", workspaceId) : null;
  const [revealed, setRevealed] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // The full address (host included) comes from the admin door.
  const detail = trpc.integrations.adminListInboundSources.useQuery(
    { workspaceId: workspaceId ?? "" },
    { enabled: canAct, staleTime: 30_000, retry: false }
  );
  const found = (detail.data ?? []).find((s) => s.id === row.id);
  const address = found?.inboundUrl ?? found?.inboundPath ?? row.binding ?? "";
  const active = found ? found.active : row.state !== "paused";
  // The state the list shows for the same row; the admin door's `active`
  // (read fresher) wins for paused / live.
  const state: CardState = found
    ? found.active
      ? row.state === "paused"
        ? "live"
        : row.state
      : "paused"
    : row.state;

  const refresh = () => {
    void utils.connectors.sources.invalidate();
    // The ⋯ takes its moves from this read (Pause becomes Resume).
    void utils.connectors.connection.invalidate();
    void utils.integrations.adminListInboundSources.invalidate();
  };
  const failed = (title: string) => (err: { message: string }) =>
    addToast({
      title,
      description: readableError(err.message),
      color: "danger",
    });

  const rotate = trpc.integrations.adminRotateInboundSourceSecret.useMutation({
    onSuccess: (res) => {
      setRotating(false);
      setRevealed(res.secret);
      refresh();
    },
    onError: failed(t("rotate.failed")),
  });
  const adopt = trpc.integrations.adminSetInboundSourceService.useMutation({
    onSuccess: () => {
      addToast({
        title: t("adopt.done"),
        description: t("adopt.doneBody"),
        color: "success",
      });
      refresh();
    },
    onError: failed(t("adopt.failed")),
  });
  const toggle = trpc.integrations.adminToggleForWorkspace.useMutation({
    onSuccess: refresh,
    onError: failed(t("toggle.failed")),
  });
  const remove = trpc.integrations.adminDeleteForWorkspace.useMutation({
    onSuccess: () => {
      setDeleting(false);
      refresh();
      router.push(navHref("sources"));
    },
    onError: failed(t("delete.failed")),
  });

  const lastArrival =
    row.intakes
      .map((i) => i.lastArrivalAt)
      .filter((a): a is string => !!a)
      .sort()
      .at(-1) ?? null;

  const rail = (
    <div className="flex flex-col gap-4">
      {address && <LabeledSnippet label={t("rail.url")} value={address} />}
      <details className="text-[11.5px] text-foreground/65">
        <summary className="cursor-pointer text-[12px] font-medium text-foreground/80">
          {t("rail.howToTitle")}
        </summary>
        <p className="mt-1.5">{t("rail.howTo")}</p>
      </details>
      {service === "github" && (
        <p className="text-[12px] text-foreground/65">{t("rail.githubNote")}</p>
      )}
      {!canAct && (
        <p className="text-[12px] text-foreground/65">{t("rail.adminOnly")}</p>
      )}
      <FactsGrid
        columns={2}
        facts={[
          {
            label: t("fact.space"),
            value:
              spaceName && spaceHref ? (
                <Link
                  href={spaceHref}
                  className="underline-offset-2 hover:underline"
                >
                  {spaceName}
                </Link>
              ) : (
                (spaceName ?? t("fact.pod"))
              ),
          },
          {
            label: t("fact.lastArrival"),
            value: lastArrival
              ? formatRelative(lastArrival)
              : t("fact.noArrival"),
          },
        ]}
      />
    </div>
  );

  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          title: row.name,
          summary: t(
            !active
              ? "summary.paused"
              : service === "github"
                ? "summary.github"
                : "summary.live"
          ),
          status: {
            kind: toneOfState(state),
            label: tList(`state.${state}`),
          },
          overflow: (
            <ConnectionMenu
              controls={controlsOf(actions)}
              handlers={
                canAct
                  ? {
                      adopt: () =>
                        adopt.mutate({
                          id: row.id,
                          workspaceId: workspaceId!,
                          service: "github",
                        }),
                      rotate: () => setRotating(true),
                      pause: () =>
                        toggle.mutate({
                          id: row.id,
                          workspaceId: workspaceId!,
                          active: false,
                        }),
                      resume: () =>
                        toggle.mutate({
                          id: row.id,
                          workspaceId: workspaceId!,
                          active: true,
                        }),
                      remove: () => setDeleting(true),
                    }
                  : {}
              }
            />
          ),
          breadcrumb: [
            { label: navWord("sources"), href: navHref("sources") },
            ...(serviceCrumb ? [serviceCrumb] : []),
            { label: row.name },
          ],
        }}
        rail={rail}
        railLabel={row.name}
      >
        <WebhookDeliveries
          sourceId={row.id}
          workspaceId={workspaceId}
          canRead={canAct}
          active={active}
        />
        {extras}
      </ObjectPage>

      <Modal
        isOpen={revealed !== null}
        onClose={() => setRevealed(null)}
        size="md"
        placement="center"
        isDismissable={false}
        hideCloseButton
      >
        <ModalContent>
          <ModalHeader className="text-[15px] font-medium">
            {t("reveal.title", { name: row.name })}
          </ModalHeader>
          <ModalBody className="gap-3">
            <SaveOnceBanner />
            {revealed && (
              <LabeledSnippet label={t("reveal.secret")} value={revealed} />
            )}
          </ModalBody>
          <ModalFooter>
            <Button
              color="primary"
              size="sm"
              radius="md"
              onPress={() => setRevealed(null)}
            >
              {t("reveal.done")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <ConfirmModal
        isOpen={rotating}
        onClose={() => setRotating(false)}
        onConfirm={() =>
          rotate.mutate({ id: row.id, workspaceId: workspaceId! })
        }
        title={t("rotate.title", { name: row.name })}
        consequence={t("rotate.consequence")}
        confirmLabel={t("rotate.confirm")}
        confirmColor="warning"
        isPending={rotate.isPending}
      />
      <ConfirmModal
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={() =>
          remove.mutate({ id: row.id, workspaceId: workspaceId! })
        }
        title={t("delete.title", { name: row.name })}
        consequence={t("delete.consequence")}
        confirmLabel={t("delete.confirm")}
        isPending={remove.isPending}
      />
    </PageShell>
  );
}
