"use client";

/**
 * "GitHub pushes by your AIs" — the person's grant `agent_github_push` (0539,
 * design 2763e190 G2b; plan ee2121e6 C): whether their AIs' code runs may push
 * branches and open pull requests, and to which repositories, through a token
 * handed to one live run (`POST /focus-sessions/:id/github-pass`).
 * Read through `preferences.agentGithubPush`, written only through the
 * person-only door `preferences.setAgentGithubPush` (it refuses every key, an
 * agent's included).
 *
 * At rest: the current grant and its verbs. Not allowed: "Allow…" opens the
 * repositories field (one rung away). Allowed: "Change repositories" opens it
 * filled, and saving re-sends the whole list through the same door (no
 * withdraw in between, so live runs keep their pass); "Withdraw" sends null.
 * The field refuses more than `GITHUB_GRANT_MAX_REPOSITORIES` before sending.
 * `AgentGithubPushView` answers each state from props, so a render test pins
 * it; the reads and the write live in `AgentGithubPushCard`.
 *
 * THE CODE-HOST PLACE (plan 388d5136 lane A4): the same card holds the
 * person's GitHub connection, through the Control Plane's verified flow
 * (`preferences.codeHostConnections` / `connectCodeHost` /
 * `disconnectCodeHost`, person-only): who is connected on which account and
 * when it was verified, the repositories each installation covers (a failed
 * read says so with Retry; passes switched off say so), with Connect and
 * Disconnect. Above both, one row of marks says what an agent push needs
 * (`codeHostLinks`, code-host-model.ts): the connection, the grant, passes;
 * the next missing step the person can take is the ONE filled button.
 * Connect sends the browser to GitHub; the CP's confirm page returns through
 * the pod host's `/admin/code-host` to `#code-host` here.
 */

import { useEffect, useState } from "react";
import { Button, Input, addToast } from "@heroui/react";
import { Check, HelpCircle, X } from "lucide-react";
import { GITHUB_GRANT_MAX_REPOSITORIES } from "@synap-core/types/preferences/model";
import { TRPCClientError } from "@trpc/client";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { SectionCard } from "../../../components/section-card";
import { GITHUB_PUSH_ANCHOR } from "../../../../_lib/object/agent-runs";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { StatusPill, type StatusKind } from "../../../components/status-pill";
import { formatDate } from "../../../../../lib/format";
import {
  codeHostLinks,
  MINT_DISABLED,
  type CodeHostConnection,
  type CodeHostLinks,
  type LinkState,
} from "./code-host-model";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/** The repositories typed in the field: `owner/name`, by commas or spaces. */
export function parseRepositories(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean);
}

export type AgentGithubPushState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | {
      kind: "ready";
      /** The granted repositories; null = not allowed. */
      repositories: string[] | null;
      pending: boolean;
      onAllow: (repositories: string[]) => void;
      onWithdraw: () => void;
    };

export type CodeHostState =
  | { kind: "loading" }
  | {
      kind: "failed";
      /** The refusal's code (`reasonCode`), when the pod or the CP named one. */
      reason?: string;
      onRetry: () => void;
    }
  | {
      kind: "ready";
      connections: CodeHostConnection[];
      /** Connect or Disconnect in flight. */
      pending: boolean;
      onConnect: () => void;
      onDisconnect: (installationId: string) => void;
      onRetry: () => void;
    };

/** The pod cannot reach a Control Plane for GitHub: Retry will not change it. */
const NO_CONTROL_PLANE = new Set([
  "GITHUB_NO_CONTROL_PLANE",
  "GITHUB_POD_NOT_ENROLLED",
]);

/** At most this many repository names in a connection's line. */
const NAMES_SHOWN = 5;

const LINK_KIND: Record<LinkState, StatusKind> = {
  ok: "healthy",
  missing: "down",
  unknown: "unknown",
};
const LINK_ICON = { ok: Check, missing: X, unknown: HelpCircle } as const;

/** What an agent push needs, one mark per link: the connection, the grant, passes. */
function CodeHostLinksRow({ links }: { links: CodeHostLinks }) {
  const t = useT(CATALOGS);
  const label = {
    connection: {
      ok: t("codeHost.link.connection.ok"),
      missing: t("codeHost.link.connection.missing"),
      unknown: t("codeHost.link.connection.unknown"),
    },
    grant: {
      ok: t("codeHost.link.grant.ok"),
      missing: t("codeHost.link.grant.missing"),
      unknown: t("codeHost.link.grant.unknown"),
    },
    passes: {
      ok: t("codeHost.link.passes.ok"),
      missing: t("codeHost.link.passes.missing"),
      unknown: t("codeHost.link.passes.unknown"),
    },
  };
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      data-testid="code-host-links"
      role="group"
      aria-label={t("codeHost.needs")}
    >
      <span className="text-[12.5px] text-foreground/65">
        {t("codeHost.needs")}
      </span>
      {(["connection", "grant", "passes"] as const).map((link) => (
        <span key={link} data-link={link} data-state={links[link]}>
          <StatusPill
            kind={LINK_KIND[links[link]]}
            icon={LINK_ICON[links[link]]}
            label={label[link][links[link]]}
          />
        </span>
      ))}
    </div>
  );
}

/** One verified installation: who, where, when, and what it covers. */
function CodeHostConnectionRow({
  connection: c,
  pending,
  onDisconnect,
  onRetry,
}: {
  connection: CodeHostConnection;
  pending: boolean;
  onDisconnect: (installationId: string) => void;
  onRetry: () => void;
}) {
  const t = useT(CATALOGS);
  const as =
    c.verifiedAs === "account_owner"
      ? t("codeHost.verifiedAs.account_owner")
      : c.verifiedAs === "org_admin"
        ? t("codeHost.verifiedAs.org_admin")
        : null;
  const r = c.repositories;
  let covers = null;
  if (r && "error" in r) {
    covers =
      r.error === MINT_DISABLED ? (
        <span>{t("codeHost.passesOff")}</span>
      ) : (
        // A failed read is never an empty list.
        <span className="flex flex-wrap items-center gap-2">
          <span>{t("codeHost.reposFailed")}</span>
          <Button size="sm" variant="light" onPress={onRetry}>
            {t("codeHost.retry")}
          </Button>
        </span>
      );
  } else if (r) {
    const shown = r.names.slice(0, NAMES_SHOWN);
    const more = r.names.length - shown.length;
    covers = (
      <span>
        {r.selection === "all"
          ? t("codeHost.coversAll", { account: c.account.login })
          : shown.length === 0
            ? t("codeHost.coversNone")
            : more > 0
              ? t("codeHost.coversMore", {
                  names: shown.join(", "),
                  count: more,
                })
              : r.truncated
                ? t("codeHost.coversAndMore", { names: shown.join(", ") })
                : t("codeHost.covers", { names: shown.join(", ") })}
      </span>
    );
  }
  return (
    <li
      className="flex flex-wrap items-start gap-3"
      data-installation={c.installationId}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-[13px]">
        <span className="text-foreground/80">
          {t("codeHost.connectedAs", {
            login: c.connectedAs,
            account: c.account.login,
          })}
          {as ? ` · ${as}` : ""}
        </span>
        <span className="text-[12.5px] text-foreground/65">
          {t("codeHost.verifiedAt", { date: formatDate(c.verifiedAt) })}
        </span>
        {covers && (
          <span
            className="text-[12.5px] text-foreground/65"
            data-testid="code-host-covers"
          >
            {covers}
          </span>
        )}
      </div>
      <Button
        size="sm"
        variant="light"
        color="danger"
        isDisabled={pending}
        onPress={() => onDisconnect(c.installationId)}
      >
        {t("codeHost.disconnect")}
      </Button>
    </li>
  );
}

function CodeHostSection({
  state,
  primary,
}: {
  state: CodeHostState;
  /** Connect is the person's next move: the one filled button. */
  primary: boolean;
}) {
  const t = useT(CATALOGS);
  if (state.kind === "loading") return <ResourceRowSkeleton count={1} />;
  if (state.kind === "failed") {
    // A failed read is never "not connected".
    return (
      <ResourceRowError
        message={t("codeHost.failed")}
        hint={
          state.reason && NO_CONTROL_PLANE.has(state.reason)
            ? t("codeHost.noControlPlane")
            : undefined
        }
        onRetry={state.onRetry}
      />
    );
  }
  if (state.connections.length === 0) {
    return (
      <div className="flex min-h-12 flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 text-[13px] text-foreground/80">
          {t("codeHost.notConnected")}
        </span>
        <Button
          size="sm"
          color="primary"
          variant={primary ? "solid" : "light"}
          data-next={primary}
          isLoading={state.pending}
          onPress={state.onConnect}
        >
          {t("codeHost.connect")}
        </Button>
      </div>
    );
  }
  return (
    <ul className="flex flex-col gap-3" data-testid="code-host-connections">
      {state.connections.map((c) => (
        <CodeHostConnectionRow
          key={c.installationId}
          connection={c}
          pending={state.pending}
          onDisconnect={state.onDisconnect}
          onRetry={state.onRetry}
        />
      ))}
    </ul>
  );
}

export function AgentGithubPushView({
  state,
  codeHost,
}: {
  state: AgentGithubPushState;
  codeHost: CodeHostState;
}) {
  const t = useT(CATALOGS);
  const granted = state.kind === "ready" ? state.repositories : null;
  const links = codeHostLinks({
    grant: state.kind === "ready" ? state.repositories : undefined,
    connections: codeHost.kind === "ready" ? codeHost.connections : undefined,
  });
  const grantedKey = granted?.join(",") ?? "";
  // The repositories field, open to allow or to change them; null = closed.
  // It belongs to the grant it was opened on: a grant that changed (saved,
  // or withdrawn) closes it; a refused save leaves it open as typed.
  const [opened, setOpened] = useState<{ on: string; text: string } | null>(
    null
  );
  const draft = opened && opened.on === grantedKey ? opened.text : null;
  const setDraft = (text: string | null) =>
    setOpened(text === null ? null : { on: grantedKey, text });

  let body;
  if (state.kind === "loading") {
    body = <ResourceRowSkeleton count={1} />;
  } else if (state.kind === "failed") {
    // A failed read is never "not allowed".
    body = (
      <ResourceRowError
        message={t("githubPush.failed")}
        onRetry={state.onRetry}
      />
    );
  } else {
    const repositories = parseRepositories(draft ?? "");
    const tooMany = repositories.length > GITHUB_GRANT_MAX_REPOSITORIES;
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex min-h-12 flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1 text-[13px] text-foreground/80">
            {granted
              ? t("githubPush.on", { repositories: granted.join(", ") })
              : t("githubPush.off")}
          </span>
          {draft === null &&
            (granted ? (
              <>
                <Button
                  size="sm"
                  variant="light"
                  isDisabled={state.pending}
                  onPress={() => setDraft(granted.join(", "))}
                >
                  {t("githubPush.change")}
                </Button>
                <Button
                  size="sm"
                  variant="light"
                  color="danger"
                  isDisabled={state.pending}
                  onPress={state.onWithdraw}
                >
                  {t("githubPush.withdraw")}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                color={links.next === "grant" ? "primary" : "default"}
                variant={links.next === "grant" ? "solid" : "light"}
                data-next={links.next === "grant"}
                isDisabled={state.pending}
                onPress={() => setDraft("")}
              >
                {t("githubPush.allowOpen")}
              </Button>
            ))}
        </div>
        {draft !== null && (
          <form
            className="flex flex-wrap items-start gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (repositories.length > 0 && !tooMany)
                state.onAllow(repositories);
            }}
          >
            <Input
              size="sm"
              className="min-w-0 flex-1"
              label={t("githubPush.repositories")}
              description={t("githubPush.repositoriesHint", {
                max: GITHUB_GRANT_MAX_REPOSITORIES,
              })}
              value={draft}
              onValueChange={setDraft}
              isInvalid={tooMany}
              errorMessage={
                tooMany
                  ? t("githubPush.tooMany", {
                      max: GITHUB_GRANT_MAX_REPOSITORIES,
                    })
                  : undefined
              }
            />
            <Button
              size="sm"
              type="submit"
              color="primary"
              variant="flat"
              isDisabled={repositories.length === 0 || tooMany}
              isLoading={state.pending}
            >
              {granted ? t("githubPush.save") : t("githubPush.allow")}
            </Button>
            <Button size="sm" variant="light" onPress={() => setDraft(null)}>
              {t("githubPush.cancel")}
            </Button>
          </form>
        )}
      </div>
    );
  }
  return (
    <div id="code-host" className="scroll-mt-6">
      <SectionCard title={t("githubPush.title")} hint={t("githubPush.hint")}>
        <div className="flex flex-col gap-4">
          <CodeHostLinksRow links={links} />
          <div data-testid="code-host">
            <CodeHostSection
              state={codeHost}
              primary={links.next === "connect"}
            />
          </div>
          {/* A held GitHub-push cannot-run reason's door (`cannotRunDoorHref`) lands here. */}
          <div
            id={GITHUB_PUSH_ANCHOR}
            className="scroll-mt-6"
            data-testid="agent-github-push"
          >
            {body}
          </div>
        </div>
      </SectionCard>
    </div>
  );
}

export function AgentGithubPushCard() {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const grant = trpc.preferences.agentGithubPush.useQuery(undefined, {
    staleTime: 30_000,
  });
  useEffect(() => {
    if (grant.error) redirectToLoginIfUnauthorized(grant.error);
  }, [grant.error]);
  const set = trpc.preferences.setAgentGithubPush.useMutation({
    onSuccess: (res) => {
      void utils.preferences.agentGithubPush.invalidate();
      addToast({
        title: res.grant
          ? t("githubPush.allowed", {
              repositories: res.grant.repositories.join(", "),
            })
          : t("githubPush.withdrawn"),
        color: "success",
      });
    },
    onError: (err) => {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      // The door's own words: which repository it refused, or why.
      addToast({
        title: t("githubPush.notChanged"),
        description: err.message,
        color: "danger",
      });
    },
  });

  const connections = trpc.preferences.codeHostConnections.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  useEffect(() => {
    if (connections.error) redirectToLoginIfUnauthorized(connections.error);
  }, [connections.error]);
  const connect = trpc.preferences.connectCodeHost.useMutation({
    // GitHub's authorize page, top-level; the CP's confirm page brings the
    // person back here (`/admin/code-host` on the pod host).
    onSuccess: (res) => window.location.assign(res.authorizeUrl),
    onError: (err) => {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      addToast({
        title: t("codeHost.notConnectedToast"),
        description: err.message,
        color: "danger",
      });
    },
  });
  const disconnect = trpc.preferences.disconnectCodeHost.useMutation({
    onSuccess: () => {
      void utils.preferences.codeHostConnections.invalidate();
      addToast({ title: t("codeHost.disconnected"), color: "success" });
    },
    onError: (err) => {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      addToast({
        title: t("codeHost.notDisconnected"),
        description: err.message,
        color: "danger",
      });
    },
  });
  const reason = (
    connections.error as { data?: { reasonCode?: unknown } | null } | null
  )?.data?.reasonCode;
  const codeHost: CodeHostState = connections.isError
    ? {
        kind: "failed",
        reason: typeof reason === "string" ? reason : undefined,
        onRetry: () => void connections.refetch(),
      }
    : !connections.data
      ? { kind: "loading" }
      : {
          kind: "ready",
          connections: connections.data.connections,
          pending: connect.isPending || disconnect.isPending,
          onConnect: () => connect.mutate(),
          onDisconnect: (installationId) =>
            disconnect.mutate({ installationId }),
          onRetry: () => void connections.refetch(),
        };

  const state: AgentGithubPushState = grant.isError
    ? { kind: "failed", onRetry: () => void grant.refetch() }
    : !grant.data
      ? { kind: "loading" }
      : {
          kind: "ready",
          repositories: grant.data.grant?.repositories ?? null,
          pending: set.isPending,
          onAllow: (repositories) => set.mutate({ repositories }),
          onWithdraw: () => set.mutate({ repositories: null }),
        };
  return <AgentGithubPushView state={state} codeHost={codeHost} />;
}
