"use client";

/**
 * "How I review" (founder B-3, B-4, 27 Oct 2026): only what is the person's
 * own. What the pod sets for everyone is on Purpose and defaults, which an
 * admin gets a door to (an older app's "pod defaults" link lands here).
 *
 *   Hand-offs          (admin console only) the agents the person always
 *                      lets take hand-offs:
 *                      one `governance_rules` row each, created and revoked
 *                      through `governanceRules`' own doors (`create` is the
 *                      human credential door — an agent can never set it).
 *   GitHub pushes      whether the person's AIs' code runs may push, and to
 *                      which repositories (`agent-code-push.tsx`; the
 *                      person-only door `preferences.setAgentCodePush`, so a
 *                      member's too)
 *   Your approvals     what they answered always or never (`request-rules.tsx`)
 */

import { useEffect, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { Switch, addToast } from "@heroui/react";
import { TRPCClientError } from "@trpc/client";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { PageHeader, PageShell } from "../../../components/page-header";
import { SectionCard } from "../../../components/section-card";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import {
  handOffRuleFor,
  isHandOffRule,
} from "../../../review/_lib/hand-off-rule";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { settingsHref } from "../../../../../lib/console-nav";
import { en, fr } from "./copy";
import { RequestRules } from "./request-rules";
import { useCreateGovernanceRule } from "../../../../_lib/presence/use-sensitive-actions";
import { AgentCodePushCard } from "./agent-code-push";
import { en as shellEn, fr as shellFr } from "../../../components/copy";
import { useConsoleRole } from "../../../components/side-nav-role";

const CATALOGS = { en, fr };
const SHELL = { en: shellEn, fr: shellFr };

export function ReviewSettings() {
  const t = useT(CATALOGS);
  const shell = useT(SHELL);
  const router = useRouter();
  // Hand-off rules are a power-user choice: only whoever is shown the admin
  // console sets them (founder, 15 Dec 2026, managed pods U5).
  const isAdmin = useConsoleRole() === "admin";
  return (
    <PageShell width="personal">
      <PageHeader
        title={shell("settings.page.review")}
        description={t("description")}
      />
      <div className="flex flex-col gap-4">
        {isAdmin && <HandOffRules />}
        <AgentCodePushCard />
        <RequestRules />
        {isAdmin && (
          <SectionCard title={t("defaults.title")}>
            <ResourceRow
              Icon={SlidersHorizontal}
              primary={shell("settings.page.podDefaults")}
              secondary={t("defaults.line")}
              onSelect={() => router.push(settingsHref("podDefaults"))}
              wrap
            />
          </SectionCard>
        )}
      </div>
    </PageShell>
  );
}

/** The agents the person always lets take hand-offs (B-3). */
function HandOffRules() {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const agents = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  const rules = trpc.governanceRules.list.useQuery({});
  useEffect(() => {
    const err = agents.error ?? rules.error;
    if (err) redirectToLoginIfUnauthorized(err);
  }, [agents.error, rules.error]);

  // With the proof of presence (W3 slice 3): a sensitive action.
  const create = useCreateGovernanceRule();
  const revoke = trpc.governanceRules.revoke.useMutation();
  const [pending, setPending] = useState<string | null>(null);

  const ruleByAgent = new Map(
    (rules.data?.rules ?? [])
      .filter(isHandOffRule)
      .map((r) => [r.agentUserId as string, r])
  );

  async function toggle(agentId: string, name: string, on: boolean) {
    setPending(agentId);
    try {
      const rule = ruleByAgent.get(agentId);
      if (on && !rule) {
        await create.mutateAsync(
          // The helper's draft IS the door's input.
          handOffRuleFor(agentId) as Parameters<typeof create.mutateAsync>[0]
        );
      } else if (!on && rule) {
        await revoke.mutateAsync({ id: rule.id });
      }
      await utils.governanceRules.list.invalidate();
      addToast({
        title: on
          ? t("handOffs.allowed", { name })
          : t("handOffs.asksAgain", { name }),
        color: "success",
      });
    } catch (err) {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      addToast({
        title: t("handOffs.notChanged"),
        description: t("handOffs.notChangedHint"),
        color: "danger",
      });
    } finally {
      setPending(null);
    }
  }

  const rows = agents.data ?? [];
  return (
    <SectionCard title={t("handOffs.title")} hint={t("handOffs.hint")}>
      {agents.isLoading || rules.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : agents.isError || rules.isError ? (
        <ResourceRowError
          message={t("handOffs.failed")}
          onRetry={() => {
            void agents.refetch();
            void rules.refetch();
          }}
        />
      ) : rows.length === 0 ? (
        <ResourceRowEmpty message={t("handOffs.empty")} />
      ) : (
        <ul className="-mx-2 divide-y divide-foreground/[0.05]">
          {rows.map((a: { id: string; name?: string | null }) => {
            const name = a.name || resolveObjectNoun("agent");
            const on = ruleByAgent.has(a.id);
            return (
              <li
                key={a.id}
                className="flex min-h-12 items-center gap-3 px-3 py-2"
              >
                <span className="min-w-0 flex-1 truncate type-caption font-medium text-foreground">
                  {name}
                </span>
                <span className="type-meta text-foreground/65">
                  {on ? t("handOffs.on") : t("handOffs.off")}
                </span>
                <Switch
                  size="sm"
                  isSelected={on}
                  isDisabled={pending === a.id}
                  onValueChange={(next) => void toggle(a.id, name, next)}
                  aria-label={t("handOffs.aria", { name })}
                />
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
