"use client";

/**
 * The page of ONE GitHub account on Sources (`/sources/code_host:<id>`, slice
 * BE5; design fa4dc38b, POC surface 66c23d36, validated 22 Dec 2026): the
 * person's verified GitHub installation, so they can see what it brings in,
 * where it lands, and act when it needs them. An Object page, column + rail:
 *
 *   header  the GitHub mark, its name, ONE state chip, ONE filled button only
 *           when a move applies (`githubAccountView`), ⋯ (Disconnect)
 *   main    What comes in (the intake, how and when, where it lands · Change)
 *           What came in (once a space is chosen: EXPLAIN, see below)
 *   rail    account, verified as, repositories, agents' access (a door to
 *           Settings › How I review `#code-host`)
 *
 * Reads: the row (`connectors.sources`, from the route), the installation
 * (`preferences.codeHostConnections`: who verified it, its repositories),
 * `workspaces.list` (the space's name, the spaces the person may choose).
 * Writes: `preferences.setCodeHostSpace` (Choose a space) and
 * `preferences.disconnectCodeHost` (confirmed, then back to Sources).
 *
 * "What came in" has no read yet: no door returns the facts a code host
 * brought (`connectors.sourceFeed` reads sync connections only, and the
 * GitHub App's webhook is not wired to the pod). It says so (EXPLAIN) and
 * becomes the list when that read lands.
 */

import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Alert, Button, addToast } from "@heroui/react";
import { GitPullRequest } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  ConnectionMenu,
  ReconnectButton,
} from "../../../_lib/connections/connection-menu";
import {
  controlsOf,
  type ConnectionAction,
} from "../../../_lib/connections/connection-model";
import { ObjectPage } from "../../../_lib/object/object-page";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import { ServiceMark } from "../../../_lib/object/service-mark";
import { ConfirmModal } from "../../components/confirm-modal";
import { FormModal } from "../../components/form-modal";
import { PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StopNote } from "../../components/stop-note";
import { GITHUB_ACCOUNT_CATALOGS } from "./github-account-copy";
import {
  AGENTS_ACCESS_HREF,
  REPOSITORIES_SHOWN,
  SPACES_SHOWN,
  githubAccountView,
  githubInstallationSettingsUrl,
  installationIdOf,
  lastArrivalOf,
  spaceChoices,
  type GithubAccountRow,
  type InstallationRepositories,
} from "./github-account-model";
import type { Crumb } from "./service-page-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { IntakeChip } from "./sources-list";

/** The intake a GitHub account brings (`code-activity`, BE1). */
const INTAKE = "code-activity";

/** The Control Plane's code for a repositories read while passes are off. */
const MINT_DISABLED = "GITHUB_MINT_DISABLED";

/** One verified installation, as `preferences.codeHostConnections` reads it. */
export interface GithubInstallation {
  installationId: string;
  account: { login: string; type: string };
  verifiedAs: string;
  repositories?: InstallationRepositories;
}

export type InstallationRead =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  /** `installation` null: the read answered and does not hold it. */
  | {
      kind: "ready";
      installation: GithubInstallation | null;
      /** Read again (a repositories read can fail inside a read that answered). */
      onRetry: () => void;
    };

export interface GithubAccountViewProps {
  row: GithubAccountRow;
  /** The landing space's name; null = not read (the door still opens it). */
  spaceName: string | null;
  installation: InstallationRead;
  onChooseSpace: () => void;
  onDisconnect: () => void;
  /** The moves the server offers this caller (`connectors.connection`). */
  actions?: readonly ConnectionAction[];
  /** The service step of the breadcrumb; null = it names no service. */
  serviceCrumb?: Crumb | null;
  /** The connection page's shared sections (last used, what uses it). */
  extras?: ReactNode;
}

/** The page, drawn from what was read: no request of its own. */
export function GithubAccountView({
  row,
  spaceName,
  installation,
  onChooseSpace,
  onDisconnect,
  actions = ["disconnect"],
  serviceCrumb = null,
  extras,
}: GithubAccountViewProps) {
  const t = useT(GITHUB_ACCOUNT_CATALOGS);
  const tList = useT(SOURCE_LIST_CATALOGS);
  const view = githubAccountView(row);
  const login = row.binding ?? "";
  const found =
    installation.kind === "ready" ? installation.installation : null;
  const lastArrival = lastArrivalOf(row.intakes);

  const controls = controlsOf(actions);
  // A broken sign-in: Reconnect is the ONE filled button, through GitHub's
  // own installation settings; otherwise the page's own next move.
  const reconnect = (
    <ReconnectButton
      controls={controls}
      href={found ? githubInstallationSettingsUrl(found) : null}
      external
    />
  );
  const primaryAction =
    controls.filled === "reconnect" && found ? (
      reconnect
    ) : view.move === "choose_space" ? (
      <Button color="primary" radius="md" onPress={onChooseSpace}>
        {t("move.choose_space")}
      </Button>
    ) : view.move === "open_github_settings" && found ? (
      <Button
        as="a"
        href={githubInstallationSettingsUrl(found)}
        target="_blank"
        rel="noopener noreferrer"
        color="primary"
        radius="md"
      >
        {t("move.open_github_settings")}
      </Button>
    ) : undefined;

  const how =
    view.phase === "needs_you"
      ? t("comesIn.stopped")
      : view.phase === "choose_space"
        ? t("comesIn.pushed")
        : lastArrival
          ? t("comesIn.last", { when: formatRelative(lastArrival) })
          : t("comesIn.nothingYet");
  const spaceHref = row.workspaceId
    ? objectPage("workspace", row.workspaceId)
    : null;

  return (
    <ObjectPage
      header={{
        kind: "source",
        mark: (
          <span
            aria-hidden
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-content3"
          >
            <ServiceMark service="github" size={24} decorative />
          </span>
        ),
        noun: t("noun"),
        title: row.name,
        status: {
          kind: view.tone,
          label:
            view.phase === "choose_space"
              ? t("phase.choose_space")
              : tList(`state.${view.phase}`),
        },
        primaryAction,
        overflow: (
          <ConnectionMenu
            controls={controls}
            handlers={{ disconnect: onDisconnect }}
          />
        ),
        breadcrumb: [
          { label: navWord("sources"), href: navHref("sources") },
          ...(serviceCrumb ? [serviceCrumb] : []),
          { label: row.name },
        ],
      }}
      rail={<GithubAccountRail login={login} installation={installation} />}
      railLabel={t("rail.label")}
    >
      {view.phase === "needs_you" && (
        <Alert color="warning" role="status">
          {t("needs.body")}
        </Alert>
      )}

      <SectionCard title={t("comesIn.title")}>
        <div className="flex flex-col gap-2 type-caption">
          <div className="flex flex-wrap items-center gap-2">
            <IntakeChip kind={INTAKE} />
            <span className="type-meta text-foreground/65">{how}</span>
          </div>
          {row.workspaceId ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="type-meta text-foreground/65">
                {t("comesIn.landsIn")}
              </span>
              {spaceHref ? (
                <Link
                  href={spaceHref}
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  {spaceName ?? t("comesIn.spaceUnread")}
                </Link>
              ) : (
                <span>{spaceName ?? t("comesIn.spaceUnread")}</span>
              )}
              <Button size="sm" variant="light" onPress={onChooseSpace}>
                {t("comesIn.change")}
              </Button>
            </div>
          ) : (
            <p className="type-meta text-foreground/65">
              {t("comesIn.chooseHint")}
            </p>
          )}
        </div>
      </SectionCard>

      {view.showCameIn && (
        <SectionCard title={t("cameIn.title")}>
          <StopNote
            icon={GitPullRequest}
            title={t("cameIn.emptyTitle")}
            body={t("cameIn.emptyBody")}
          />
        </SectionCard>
      )}
      {extras}
    </ObjectPage>
  );
}

/** Account, verified as, repositories, agents' access. */
function GithubAccountRail({
  login,
  installation,
}: {
  login: string;
  installation: InstallationRead;
}) {
  const t = useT(GITHUB_ACCOUNT_CATALOGS);
  const facts: { label: string; value: ReactNode }[] = [
    { label: t("rail.account"), value: login },
  ];
  if (installation.kind === "ready" && installation.installation) {
    const c = installation.installation;
    const as =
      c.verifiedAs === "account_owner"
        ? t("verifiedAs.account_owner", { login: c.account.login })
        : c.verifiedAs === "org_admin"
          ? t("verifiedAs.org_admin", { login: c.account.login })
          : null;
    if (as) facts.push({ label: t("rail.verifiedAs"), value: as });
    facts.push({
      label: t("rail.repositories"),
      value: (
        <Repositories
          login={c.account.login}
          repositories={c.repositories}
          onRetry={installation.onRetry}
        />
      ),
    });
  }
  facts.push({
    label: t("rail.agentsAccess"),
    value: (
      <Link
        href={AGENTS_ACCESS_HREF}
        className="font-medium text-primary underline-offset-2 hover:underline"
      >
        {t("agentsAccess.door")}
      </Link>
    ),
  });
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-3 type-caption">
        {facts.map((f) => (
          <div key={f.label} className="flex flex-col gap-0.5">
            <dt className="type-meta text-foreground/65">{f.label}</dt>
            <dd className="text-foreground">{f.value}</dd>
          </div>
        ))}
      </dl>
      {installation.kind === "loading" && (
        <div className="h-10 rounded-md bg-foreground/[0.06] shimmer-pulse" />
      )}
      {installation.kind === "failed" && (
        <ResourceRowError
          message={t("rail.failed")}
          onRetry={installation.onRetry}
        />
      )}
    </div>
  );
}

function Repositories({
  login,
  repositories: r,
  onRetry,
}: {
  login: string;
  repositories: InstallationRepositories | undefined;
  onRetry: () => void;
}) {
  const t = useT(GITHUB_ACCOUNT_CATALOGS);
  if (!r) return null;
  if ("error" in r) {
    if (r.error === MINT_DISABLED) {
      return (
        <span className="type-meta text-foreground/65">
          {t("repos.passesOff")}
        </span>
      );
    }
    // A failed read is never an empty list.
    return (
      <span className="flex flex-wrap items-center gap-2 type-meta text-foreground/65">
        <span role="alert">{t("repos.failed")}</span>
        <Button size="sm" variant="light" onPress={onRetry}>
          {t("retry")}
        </Button>
      </span>
    );
  }
  if (r.selection === "all") return <span>{t("repos.all", { login })}</span>;
  if (r.names.length === 0) return <span>{t("repos.none")}</span>;
  const shown = r.names.slice(0, REPOSITORIES_SHOWN);
  const more = r.names.length - shown.length;
  return (
    <ul className="flex flex-col gap-0.5">
      {shown.map((name) => (
        <li key={name} className="break-all font-mono type-meta">
          {name}
        </li>
      ))}
      {more > 0 ? (
        <li className="type-meta text-foreground/65">
          {t("repos.more", { count: more })}
        </li>
      ) : r.truncated ? (
        <li className="type-meta text-foreground/65">{t("repos.andMore")}</li>
      ) : null}
    </ul>
  );
}

/**
 * The space question (POC 5, one question): the spaces the person may write
 * in, as chips; none chosen unless there is only one.
 */
function ChooseSpaceModal({
  spaces,
  current,
  isPending,
  failed,
  onSubmit,
  onClose,
}: {
  spaces:
    | { kind: "loading" }
    | { kind: "failed"; onRetry: () => void }
    | {
        kind: "ready";
        list: readonly { id: string; name: string; role?: string | null }[];
      };
  current: string | null;
  isPending: boolean;
  failed: boolean;
  onSubmit: (workspaceId: string) => void;
  onClose: () => void;
}) {
  const t = useT(GITHUB_ACCOUNT_CATALOGS);
  const choices = useMemo(
    () =>
      spaces.kind === "ready"
        ? spaceChoices(spaces.list)
        : { options: [], preselected: null },
    [spaces]
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const chosen = picked ?? current ?? choices.preselected;
  const chosenName = choices.options.find((o) => o.id === chosen)?.name;
  const shown = showAll
    ? choices.options
    : choices.options.slice(0, SPACES_SHOWN);
  return (
    <FormModal
      title={t("space.title")}
      submitLabel={
        chosenName
          ? t("space.submit", { space: chosenName })
          : t("space.submitNone")
      }
      isPending={isPending}
      canSubmit={!!chosen && !!chosenName}
      error={failed ? t("space.failed") : null}
      onSubmit={() => chosen && onSubmit(chosen)}
      onClose={onClose}
    >
      {spaces.kind === "loading" ? (
        <div className="h-16 rounded-md bg-foreground/[0.06] shimmer-pulse" />
      ) : spaces.kind === "failed" ? (
        <ResourceRowError
          message={t("space.spacesFailed")}
          onRetry={spaces.onRetry}
        />
      ) : choices.options.length === 0 ? (
        <p className="type-meta text-foreground/65">{t("space.none")}</p>
      ) : (
        <div
          role="group"
          aria-label={t("space.group")}
          className="flex flex-wrap gap-2"
        >
          {shown.map((s) => (
            <Button
              key={s.id}
              size="sm"
              radius="md"
              variant={s.id === chosen ? "flat" : "bordered"}
              color={s.id === chosen ? "primary" : "default"}
              aria-pressed={s.id === chosen}
              onPress={() => setPicked(s.id)}
            >
              {s.name}
            </Button>
          ))}
          {!showAll && choices.options.length > SPACES_SHOWN && (
            <Button size="sm" variant="light" onPress={() => setShowAll(true)}>
              {t("space.showAll", { n: choices.options.length })}
            </Button>
          )}
        </div>
      )}
    </FormModal>
  );
}

/** The page with its reads and writes (the route renders it for a `code_host` row). */
export function GithubAccountPage({
  row,
  actions,
  spaceName,
  serviceCrumb,
  extras,
}: {
  row: GithubAccountRow;
  actions: readonly ConnectionAction[];
  spaceName: string | null;
  serviceCrumb: Crumb | null;
  /** The connection page's shared sections (last used, what uses it). */
  extras?: ReactNode;
}) {
  const t = useT(GITHUB_ACCOUNT_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const installationId = installationIdOf(row.id);
  const [choosing, setChoosing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  // The same read (and cache) as Settings › How I review's code-host card.
  const connections = trpc.preferences.codeHostConnections.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });

  const setSpace = trpc.preferences.setCodeHostSpace.useMutation({
    // The page stays: its chip and button change (no receipt).
    onSuccess: async () => {
      await utils.connectors.sources.invalidate();
      setChoosing(false);
    },
  });
  const disconnect = trpc.preferences.disconnectCodeHost.useMutation({
    // The account leaves the screen: one receipt, back to Sources.
    onSuccess: () => {
      setDisconnecting(false);
      void utils.connectors.sources.invalidate();
      void utils.preferences.codeHostConnections.invalidate();
      addToast({
        title: t("disconnect.done", { name: row.name }),
        color: "success",
      });
      router.push(navHref("sources"));
    },
    onError: () => {
      setDisconnecting(false);
      addToast({
        title: t("disconnect.failed", { name: row.name }),
        color: "danger",
      });
    },
  });

  const installation: InstallationRead = connections.isError
    ? { kind: "failed", onRetry: () => void connections.refetch() }
    : !connections.data
      ? { kind: "loading" }
      : {
          kind: "ready",
          installation:
            connections.data.connections.find(
              (c) => c.installationId === installationId
            ) ?? null,
          onRetry: () => void connections.refetch(),
        };

  return (
    <PageShell width="wide">
      <GithubAccountView
        row={row}
        spaceName={spaceName}
        serviceCrumb={serviceCrumb}
        installation={installation}
        extras={extras}
        onChooseSpace={() => {
          setSpace.reset();
          setChoosing(true);
        }}
        onDisconnect={() => setDisconnecting(true)}
        actions={actions}
      />
      {choosing && (
        <ChooseSpaceModal
          spaces={
            spaces.isError
              ? { kind: "failed", onRetry: () => void spaces.refetch() }
              : !spaces.data
                ? { kind: "loading" }
                : { kind: "ready", list: spaces.data }
          }
          current={row.workspaceId}
          isPending={setSpace.isPending}
          failed={setSpace.isError}
          onSubmit={(workspaceId) =>
            setSpace.mutate({ installationId, workspaceId })
          }
          onClose={() => setChoosing(false)}
        />
      )}
      <ConfirmModal
        isOpen={disconnecting}
        onClose={() => setDisconnecting(false)}
        onConfirm={() => disconnect.mutate({ installationId })}
        title={t("disconnect.title", { name: row.name })}
        consequence={t("disconnect.consequence")}
        confirmLabel={t("disconnect.confirm")}
        isPending={disconnect.isPending}
      />
    </PageShell>
  );
}
