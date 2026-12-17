"use client";

/**
 * Pod health's header action, "Analyze with AI" (pod health W3, plan Q5):
 * the page's ONE filled button. It runs the "Analyze pod health" playbook
 * through the one run door (`playbooks.run`) with the scope the person
 * picks; the scopes other than the whole pod sit in ⋯.
 *
 * Its state is `analyzeHeaderState` (`podHealth.analysis`):
 *   omit     no playbook on this pod, no pack: nothing drawn
 *   reading  a quiet placeholder
 *   failed   "Couldn’t check the analysis" + Retry, never filled
 *   live     "Analyzing… · Open run", never filled: a second press would
 *            start a second run (the door holds only runs with a subject)
 *   pack     filled "Review the pack" (`/proposal/<id>`); "Analyze again"
 *            in ⋯
 *   ready    filled "Analyze with AI"; the narrower scopes in ⋯
 *
 * The view is props only (a render test pins each state); `AnalyzeHeader`
 * holds the read and the run.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Spinner,
  addToast,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import type { TFunction } from "@synap-core/types/i18n";
import { HEALTH_CATALOGS, type en } from "./copy";
import {
  ANALYZE_SCOPES,
  analysisPollMs,
  analyzeHeaderState,
  runFailure,
  runOutcome,
  type AnalyzeHeaderState,
  type AnalyzeScope,
  type RunOutcome,
} from "./health-page-model";

type T = TFunction<typeof en>;

export interface AnalyzeHeaderViewProps {
  state: AnalyzeHeaderState;
  /** A run is being asked for right now. */
  starting: boolean;
  onAnalyze: (playbookId: string, scope: AnalyzeScope) => void;
  onRetry: () => void;
}

/** The ⋯ menu of scopes: the run's other ways, one rung away. */
function ScopeMenu({
  playbookId,
  items,
  disabled,
  onAnalyze,
}: {
  playbookId: string;
  items: ReadonlyArray<{ value: AnalyzeScope; label: string }>;
  disabled: boolean;
  onAnalyze: AnalyzeHeaderViewProps["onAnalyze"];
}) {
  const t = useT(HEALTH_CATALOGS);
  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="flat"
          radius="md"
          aria-label={t("analyze.more")}
          isDisabled={disabled}
        >
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={t("analyze.more")}
        onAction={(key) => onAnalyze(playbookId, String(key) as AnalyzeScope)}
      >
        {items.map((item) => (
          <DropdownItem key={item.value}>{item.label}</DropdownItem>
        ))}
      </DropdownMenu>
    </Dropdown>
  );
}

export function AnalyzeHeaderView({
  state,
  starting,
  onAnalyze,
  onRetry,
}: AnalyzeHeaderViewProps) {
  const t = useT(HEALTH_CATALOGS);
  switch (state.kind) {
    case "omit":
      return null;
    case "reading":
      return (
        <div
          role="status"
          aria-label={t("analyze.reading")}
          data-testid="analyze-reading"
          className="h-8 w-36 rounded-md bg-foreground/[0.07] shimmer-pulse"
        />
      );
    case "failed":
      return (
        <div className="flex items-center gap-2" data-testid="analyze-failed">
          <p className="text-[13px] text-foreground/65">
            {t("analyze.failed")}
          </p>
          <Button size="sm" radius="md" variant="flat" onPress={onRetry}>
            {t("analyze.retry")}
          </Button>
        </div>
      );
    case "live":
      return (
        <div
          className="flex items-center gap-2 text-[13px]"
          aria-live="polite"
          data-testid="analyze-live"
        >
          <Spinner size="sm" aria-hidden />
          <span className="text-foreground">{t("analyze.live")}</span>
          <span aria-hidden className="text-foreground/40">
            ·
          </span>
          <Link
            href={state.runHref}
            className="text-primary underline-offset-2 hover:underline"
          >
            {t("analyze.openRun")}
          </Link>
        </div>
      );
    case "pack":
      return (
        <div className="flex items-center gap-2">
          <Button
            as={Link}
            href={state.packHref}
            color="primary"
            size="sm"
            radius="md"
            data-header-primary=""
          >
            {t("analyze.review")}
          </Button>
          {state.playbookId && (
            <ScopeMenu
              playbookId={state.playbookId}
              disabled={starting}
              onAnalyze={onAnalyze}
              items={ANALYZE_SCOPES.map((s) => ({
                value: s.value,
                label:
                  s.value === "whole pod" ? t("analyze.again") : t(s.label),
              }))}
            />
          )}
        </div>
      );
    case "ready": {
      const playbookId = state.playbookId;
      return (
        <div className="flex items-center gap-2">
          <Button
            color="primary"
            size="sm"
            radius="md"
            data-header-primary=""
            isLoading={starting}
            onPress={() => onAnalyze(playbookId, "whole pod")}
          >
            {t("analyze.run")}
          </Button>
          <ScopeMenu
            playbookId={playbookId}
            disabled={starting}
            onAnalyze={onAnalyze}
            items={ANALYZE_SCOPES.filter((s) => s.value !== "whole pod").map(
              (s) => ({ value: s.value, label: t(s.label) })
            )}
          />
        </div>
      );
    }
  }
}

/** What the page tells the person after the run door answered. */
export interface RunNotice {
  /** Where the page goes at once (a started or live run), if anywhere. */
  navigate: string | null;
  toast: {
    title: string;
    description?: string;
    color: "default" | "success" | "warning" | "danger";
    /** A door in the toast (the request, the draft). */
    href?: string;
  } | null;
}

export function runNotice(t: T, outcome: RunOutcome): RunNotice {
  switch (outcome.kind) {
    case "opened":
      return { navigate: outcome.href, toast: null };
    case "blocked":
      return {
        navigate: null,
        toast: {
          title: t("analyze.blocked"),
          color: "warning",
          ...(outcome.skills.length > 0
            ? {
                description: t("analyze.blocked.skills", {
                  skills: outcome.skills.join(", "),
                }),
              }
            : outcome.detail
              ? { description: outcome.detail }
              : {}),
        },
      };
    case "proposed":
      return {
        navigate: null,
        toast: {
          title: t("analyze.proposed"),
          color: "default",
          ...(outcome.href ? { href: outcome.href } : {}),
        },
      };
    case "draft":
      return {
        navigate: null,
        toast: {
          title: t("analyze.draft"),
          color: "default",
          ...(outcome.href ? { href: outcome.href } : {}),
        },
      };
    case "notStarted":
      return {
        navigate: null,
        toast: {
          title: t("analyze.notStarted"),
          color: "warning",
          ...(outcome.detail ? { description: outcome.detail } : {}),
        },
      };
    case "failed":
      return {
        navigate: null,
        toast: {
          title: t("analyze.runFailed"),
          color: "danger",
          ...(outcome.detail ? { description: outcome.detail } : {}),
        },
      };
  }
}

/** The header action, wired: the analysis read and the run door. */
export function AnalyzeHeader() {
  const t = useT(HEALTH_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const analysis = trpc.podHealth.analysis.useQuery(undefined, {
    retry: false,
    // While the viewer's run is live, and only then: a run's end has no push
    // to pod admin, so the page looks again every minute and on focus.
    refetchInterval: (query) => analysisPollMs(query.state.data),
    refetchOnWindowFocus: (query) => analysisPollMs(query.state.data) !== false,
  });

  const tell = (outcome: RunOutcome) => {
    const notice = runNotice(t, outcome);
    if (notice.navigate) router.push(notice.navigate);
    if (notice.toast) {
      const { href, ...toast } = notice.toast;
      addToast({
        ...toast,
        endContent: href ? (
          <Button as={Link} href={href} size="sm" variant="flat" radius="md">
            {t("analyze.open")}
          </Button>
        ) : undefined,
      });
    }
  };

  const run = trpc.playbooks.run.useMutation({
    onSuccess: (answer) => tell(runOutcome(answer)),
    onError: (error) => tell(runFailure(error)),
    // Whatever it answered, the live run and the pack may have moved.
    onSettled: () => void utils.podHealth.analysis.invalidate(),
  });

  return (
    <AnalyzeHeaderView
      state={analyzeHeaderState(analysis)}
      starting={run.isPending}
      onAnalyze={(playbookId, scope) =>
        run.mutate({ playbookId, params: { scope } })
      }
      onRetry={() => void analysis.refetch()}
    />
  );
}
