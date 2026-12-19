"use client";

/**
 * "GitHub pushes by your AIs" — the person's grant `agent_github_push` (0539,
 * design 2763e190 G2b; plan ee2121e6 C): whether their AIs' code runs may push
 * branches and open pull requests, and to which repositories, through a token
 * the pod hands to one live run (`POST /focus-sessions/:id/github-pass`).
 * Read through `preferences.agentGithubPush`, written only through the
 * person-only door `preferences.setAgentGithubPush` (it refuses every key, an
 * agent's included).
 *
 * At rest: one switch and the current state. Switching it on opens the
 * repositories field and Allow (one rung away); switching it off withdraws the
 * grant. `AgentGithubPushView` answers each state from props, so a render
 * test pins it; the reads and the write live in `AgentGithubPushCard`.
 */

import { useEffect, useState } from "react";
import { Button, Input, Switch, addToast } from "@heroui/react";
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
  const [drafting, setDrafting] = useState(false);
  const [text, setText] = useState("");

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
    const granted = state.repositories;
    const repositories = parseRepositories(text);
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex min-h-12 items-center gap-3">
          <span className="min-w-0 flex-1 text-[13px] text-foreground/80">
            {granted
              ? t("githubPush.on", { repositories: granted.join(", ") })
              : t("githubPush.off")}
          </span>
          <Switch
            size="sm"
            isSelected={granted !== null || drafting}
            isDisabled={state.pending}
            onValueChange={(next) => {
              if (granted) {
                if (!next) {
                  setDrafting(false);
                  state.onWithdraw();
                }
              } else {
                setDrafting(next);
              }
            }}
            aria-label={t("githubPush.aria")}
          />
        </div>
        {!granted && drafting && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (repositories.length > 0) state.onAllow(repositories);
            }}
          >
            <Input
              size="sm"
              className="min-w-0 flex-1"
              label={t("githubPush.repositories")}
              description={t("githubPush.repositoriesHint")}
              value={text}
              onValueChange={setText}
            />
            <Button
              size="sm"
              type="submit"
              color="primary"
              variant="flat"
              isDisabled={repositories.length === 0}
              isLoading={state.pending}
            >
              {t("githubPush.allow")}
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
