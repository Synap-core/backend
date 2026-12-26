"use client";

/**
 * ONE page for ONE connection of any kind (`/sources/<id>`): an account, a
 * key, an events hook, a feed or a GitHub account. It reads the one
 * `connectors.connection` door, draws the read's own answers (loading, failed,
 * not found) once, and gives every kind the same two closing sections (last
 * used, what uses it) after that kind's own body. A key has no body of its own
 * beyond what comes in, so it is drawn here, with its moves taken from the
 * server's `actions` (`controlsOf`: the ONE filled button is Reconnect when a
 * sign-in broke; the rest, destructive last, sit behind ⋯).
 *
 * The other kinds keep their body in their own file and carry the shared
 * sections as `extras` and take the same `actions`: every kind draws its header
 * moves through `controlsOf` (`ConnectionMenu`, `ReconnectButton`).
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { addToast } from "@heroui/react";
import { Plug } from "lucide-react";
import { resolveObjectIdentity } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { readableError } from "../../../../lib/format";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ObjectPage } from "../../../_lib/object/object-page";
import { ConnectionExtras } from "../../../_lib/connections/connection-extras";
import {
  ConnectionMenu,
  ReconnectButton,
} from "../../../_lib/connections/connection-menu";
import {
  kindLabelOf,
  personOf,
  type ConnectionIdentity,
} from "../../../_lib/connections/connection-words";
import { addAnotherHref } from "../../../_lib/connections/connection-row-model";
import { CONNECTION_CATALOGS } from "../../../_lib/connections/connection-copy";
import {
  controlsOf,
  type ConnectionAction,
} from "../../../_lib/connections/connection-model";
import { ConfirmModal } from "../../components/confirm-modal";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StopNote } from "../../components/stop-note";
import { FeedSourcePage } from "./feed-source-page";
import { GithubAccountPage } from "./github-account-page";
import { DisconnectModal } from "./disconnect-connection";
import { SourcePage } from "./source-page";
import { useConnectionFacts } from "./use-source-name";
import type { Crumb } from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { serviceHref, toneOfState, type CardState } from "./source-list-model";
import { WebhookSourcePage } from "./webhook-source-page";
import { WEBHOOK_SOURCE_CATALOGS } from "./webhook-source-copy";

export function ConnectionPage({ id }: { id: string }) {
  const t = useT(CONNECTION_CATALOGS);
  const read = trpc.connectors.connection.useQuery(
    { id },
    { staleTime: 30_000, retry: false }
  );
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const crumbs = (title: string): Crumb[] => [
    { label: navWord("sources"), href: navHref("sources") },
    { label: title },
  ];

  if (read.isLoading) return <PageFallback />;
  if (read.isError || !read.data) {
    const gone = read.error?.data?.code === "NOT_FOUND";
    const title = t(gone ? "notFound.title" : "read.failed");
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{ kind: "source", title, breadcrumb: crumbs(title) }}
        >
          {gone ? (
            <>
              <StopNote icon={Plug} title={title} body={t("notFound.body")} />
              <Link
                href={navHref("sources")}
                className="self-start text-[12.5px] font-medium text-primary underline-offset-2 hover:underline"
              >
                {t("notFound.back")}
              </Link>
            </>
          ) : (
            <ResourceRowError
              message={t("read.failed")}
              onRetry={() => void read.refetch()}
            />
          )}
        </ObjectPage>
      </PageShell>
    );
  }

  const {
    connection: c,
    connectionIds,
    disconnectId,
    service,
    usedBy,
    actions,
    lastUsedAt,
    inboundService,
  } = read.data;
  const serviceCrumb: Crumb | null = service.key.startsWith("address:")
    ? null
    : { label: service.name, href: serviceHref(service.key) };
  const extras = (
    <ConnectionExtras
      usedBy={usedBy}
      lastUsedAt={lastUsedAt}
      onRetry={() => void read.refetch()}
    />
  );
  const spaceName =
    (spaces.data ?? []).find((s) => s.id === c.workspaceId)?.name ?? null;

  if (c.store === "webhook_subscription")
    return (
      <WebhookSourcePage
        row={c}
        actions={actions}
        service={inboundService}
        serviceCrumb={serviceCrumb}
        spaceName={spaceName}
        extras={extras}
      />
    );
  if (c.store === "source_config")
    return (
      <FeedSourcePage
        id={c.id}
        state={c.state}
        actions={actions}
        serviceCrumb={serviceCrumb}
        extras={extras}
      />
    );
  if (c.store === "code_host")
    return (
      <GithubAccountPage
        row={c}
        actions={actions}
        serviceCrumb={serviceCrumb}
        spaceName={spaceName}
        extras={extras}
      />
    );
  if (c.kind === "key")
    return (
      <KeyConnection
        row={c}
        actions={actions}
        serviceCrumb={serviceCrumb}
        extras={extras}
      />
    );
  const plain = (
    <PlainConnection
      row={c}
      serviceName={service.name}
      serviceKey={serviceCrumb ? service.key : null}
      actions={actions}
      disconnectId={disconnectId}
      serviceCrumb={serviceCrumb}
      extras={extras}
    />
  );
  // Sync rows are the caller's own: another member's has none to read.
  if (!c.ownedByCaller) return plain;
  return (
    <SourcePage
      connectionIds={connectionIds}
      disconnectId={disconnectId}
      noSync={plain}
      actions={actions}
      serviceCrumb={serviceCrumb}
      extras={extras}
    />
  );
}

/**
 * A connection that brings nothing in (an account no tool syncs), or another
 * member's seen by an admin: who it is, what uses it and the caller's moves.
 */
export function PlainConnection({
  row,
  serviceName,
  serviceKey,
  actions,
  disconnectId,
  serviceCrumb,
  extras,
}: {
  row: ConnectionIdentity & {
    id: string;
    state: CardState;
    /** Its own mark id (`google-calendar`): what a reconnect signs in to. */
    provider?: string;
  };
  serviceName: string;
  /** The service's id for signing in again; null = it names none. */
  serviceKey: string | null;
  actions: readonly ConnectionAction[];
  disconnectId: string | null;
  serviceCrumb: Crumb | null;
  extras?: ReactNode;
}) {
  const t = useT(CONNECTION_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const router = useRouter();
  // An admin's read: a removed tool changes what disconnecting says.
  const orphan = useConnectionFacts().factsOf(row.id)?.orphan ?? false;
  const [disconnecting, setDisconnecting] = useState(false);
  const controls = controlsOf(actions);
  const who = row.ownedByCaller
    ? personOf(row, t)
    : t("person.belongsTo", { person: personOf(row, t) });
  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          title: serviceName,
          summary: [who, row.account, kindLabelOf(row, t)]
            .filter(Boolean)
            .join(" · "),
          status: {
            kind: toneOfState(row.state),
            label: tList(`state.${row.state}`),
          },
          primaryAction: (
            <ReconnectButton
              controls={controls}
              href={addAnotherHref({
                service:
                  serviceKey && row.provider && row.provider !== "generic"
                    ? row.provider
                    : serviceKey,
                // The replaced account's page goes with it: no way back there.
                returnTo: disconnectId
                  ? null
                  : `/sources/${encodeURIComponent(row.id)}`,
                replaces: disconnectId,
              })}
            />
          ),
          overflow: (
            <ConnectionMenu
              controls={controls}
              handlers={{
                disconnect: disconnectId
                  ? () => setDisconnecting(true)
                  : undefined,
              }}
            />
          ),
          breadcrumb: [
            { label: navWord("sources"), href: navHref("sources") },
            ...(serviceCrumb ? [serviceCrumb] : []),
            { label: row.account ?? serviceName },
          ],
        }}
      >
        {disconnectId && (
          <DisconnectModal
            brokerConnectionId={disconnectId}
            name={serviceName}
            orphan={orphan}
            isOpen={disconnecting}
            onClose={() => setDisconnecting(false)}
            onDone={() => router.push(navHref("sources"))}
          />
        )}
        {row.ownedByCaller && (
          <SectionCard title={t("comesIn.title")}>
            <p className="text-[12.5px] text-foreground/65">
              {t("comesIn.nothing")}
            </p>
          </SectionCard>
        )}
        {extras}
      </ObjectPage>
    </PageShell>
  );
}

/** A connection that is only a key: what comes in, and how it arrives. */
export function KeyConnection({
  row,
  actions,
  serviceCrumb,
  extras,
}: {
  serviceCrumb: Crumb | null;
  actions: readonly ConnectionAction[];
  extras?: ReactNode;
  row: {
    /** The row's `secrets` id: what `connectors.removeKeySource` takes. */
    id: string;
    name: string;
    state: CardState;
    intakes: readonly { type: string; mode: string }[];
  };
}) {
  const t = useT(WEBHOOK_SOURCE_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const [removing, setRemoving] = useState(false);
  const controls = controlsOf(actions);
  const leave = () => {
    setRemoving(false);
    void utils.connectors.sources.invalidate();
    router.push(navHref("sources"));
  };
  const remove = trpc.connectors.removeKeySource.useMutation({
    onSuccess: () => {
      addToast({ title: t("key.remove.done"), color: "default" });
      leave();
    },
    onError: (err) => {
      // The pod's code, never its English: what to do is in the catalog.
      const code = err.data?.code;
      if (code === "NOT_FOUND") {
        addToast({ title: t("key.remove.gone"), color: "default" });
        leave();
        return;
      }
      setRemoving(false);
      addToast({
        title: t("key.remove.failed"),
        description:
          code === "FORBIDDEN"
            ? t("key.remove.forbidden")
            : readableError(err.message),
        color: "danger",
      });
    },
  });
  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "source",
          title: row.name,
          summary: t("key.summary"),
          status: {
            kind: toneOfState(row.state),
            label: tList(`state.${row.state}`),
          },
          overflow: (
            <ConnectionMenu
              controls={controls}
              handlers={{ remove: () => setRemoving(true) }}
            />
          ),
          breadcrumb: [
            { label: navWord("sources"), href: navHref("sources") },
            ...(serviceCrumb ? [serviceCrumb] : []),
            { label: row.name },
          ],
        }}
      >
        <ConfirmModal
          isOpen={removing}
          onClose={() => setRemoving(false)}
          onConfirm={() => remove.mutate({ sourceId: row.id })}
          title={t("key.remove.title", { name: row.name })}
          consequence={t("key.remove.consequence", { name: row.name })}
          confirmLabel={t("key.remove.confirm")}
          isPending={remove.isPending}
        />
        <SectionCard title={t("key.comesIn")}>
          <ul className="text-[12.5px] text-foreground/85">
            {row.intakes.map((i) => (
              <li key={i.type}>{resolveObjectIdentity(i.type).label}</li>
            ))}
          </ul>
          <p className="mt-3 text-[12.5px] text-foreground/65">
            {row.intakes.every((i) => i.mode === "push")
              ? t("key.note", { name: row.name })
              : t("key.notePull")}
          </p>
        </SectionCard>
        {extras}
      </ObjectPage>
    </PageShell>
  );
}
