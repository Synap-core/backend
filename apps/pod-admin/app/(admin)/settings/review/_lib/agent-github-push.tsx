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
 */

import { useEffect, useState } from "react";
import { Button, Input, addToast } from "@heroui/react";
import { GITHUB_GRANT_MAX_REPOSITORIES } from "@synap-core/types/preferences/model";
import { TRPCClientError } from "@trpc/client";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { SectionCard } from "../../../components/section-card";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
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

export function AgentGithubPushView({
  state,
}: {
  state: AgentGithubPushState;
}) {
  const t = useT(CATALOGS);
  const granted = state.kind === "ready" ? state.repositories : null;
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
                variant="light"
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
    <SectionCard title={t("githubPush.title")} hint={t("githubPush.hint")}>
      <div data-testid="agent-github-push">{body}</div>
    </SectionCard>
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
  return <AgentGithubPushView state={state} />;
}
