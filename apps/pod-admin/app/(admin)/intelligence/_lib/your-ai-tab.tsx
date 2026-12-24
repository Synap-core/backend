"use client";

/**
 * Your AI (the default tab of `/intelligence`): the signed-in person's own
 * Synap AI. Connected / Not connected / Paused (`synapAi.status`, the chat
 * gate's own read), the provider it runs on (`synapAi.runsOn`, the run
 * choice's read) and what it may read (its key's live grants). What it may do
 * is set in one place, its own page's May do (`/agents/[id]?tab=may`): here
 * it is ONE row, its role and the door there. Resume when it is paused.
 *
 * Apps link here when they refuse a chat because Synap AI is not connected
 * (`SYNAP_AI_CONSOLE_PATH`).
 */

import { addToast, Button } from "@heroui/react";
import { ArrowRight, ArrowUpRight, Play, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { agentAccessHref, agentHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import { permissionLabel } from "../../../oauth/consent/consent-model";
import { ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import {
  AgentRoleChip,
  useAgentRoles,
} from "../../agents/_lib/agent-role-chip";
import { agentRoleFace } from "../../agents/_lib/agent-role";
import { runsOnLine, whatItMayRead, yourAiView } from "./intelligence-model";

export function YourAiTab() {
  const utils = trpc.useUtils();
  const status = trpc.synapAi.status.useQuery(undefined, { staleTime: 30_000 });
  const runsOn = trpc.synapAi.runsOn.useQuery(undefined, { staleTime: 30_000 });
  const t = useT(ACCESS_CATALOGS);
  const roles = useAgentRoles();
  const resume = trpc.agentUsers.setPaused.useMutation({
    onSuccess: () => {
      void utils.synapAi.status.invalidate();
      addToast({ title: "Synap AI resumed", color: "default" });
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: "Couldn't resume Synap AI",
        description: readableError(e.message),
        color: "danger",
      });
    },
  });

  useEffect(() => {
    if (status.isError) redirectToLoginIfUnauthorized(status.error);
  }, [status.isError, status.error]);

  if (status.isLoading)
    return (
      <SectionCard title="Synap AI">
        <div className="h-24 rounded-medium bg-foreground/[0.05] shimmer-pulse" />
      </SectionCard>
    );
  if (status.isError || !status.data)
    return (
      <SectionCard title="Synap AI">
        <ResourceRowError
          message="Couldn't read where your Synap AI stands."
          onRetry={() => void status.refetch()}
        />
      </SectionCard>
    );

  const s = status.data;
  const view = yourAiView(s);
  const read = whatItMayRead(s.grants, permissionLabel);
  const mayHref = agentAccessHref(s.agentUserId);
  // Not connected: its key holds nothing, so there is no role to name.
  const face = agentRoleFace(s.agentUserId, s.connected ? roles : null);
  const mayRow = (primary: boolean) =>
    face.kind === "none" ? (
      <Button
        as={Link}
        href={mayHref}
        size="sm"
        radius="md"
        color={primary ? "primary" : "default"}
        variant={primary ? "solid" : "flat"}
        startContent={<ShieldCheck className="h-3.5 w-3.5" />}
      >
        Choose what it may do
      </Button>
    ) : (
      <span className="inline-flex items-center gap-2" data-synap-ai-may="">
        <span className="type-meta text-foreground/80">
          {t("access.synapAi.may")}
        </span>
        <AgentRoleChip face={face} href={mayHref} />
        <ArrowRight aria-hidden className="h-3.5 w-3.5 text-foreground/50" />
      </span>
    );

  return (
    <div className="flex flex-col gap-6">
      <SectionCard
        title="Synap AI"
        hint="Your own AI: what apps chat with when they act for you"
        actions={<StatusPill {...view.status} />}
      >
        <div className="flex flex-col gap-4">
          <p className="text-[13px] text-foreground/80">{view.sentence}</p>

          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[10rem_1fr]">
            <dt className="text-[12px] text-foreground/65">Runs on</dt>
            <dd className="text-[12.5px] text-foreground">
              {runsOn.isLoading ? (
                <span className="text-foreground/65">Reading…</span>
              ) : runsOn.isError || !runsOn.data ? (
                <ResourceRowError
                  compact
                  message="Couldn't read the provider it runs on."
                  onRetry={() => void runsOn.refetch()}
                />
              ) : (
                runsOnLine(runsOn.data)
              )}
            </dd>

            <dt className="text-[12px] text-foreground/65">What it may read</dt>
            <dd className="text-[12.5px] text-foreground">
              {read.lines.length === 0 ? (
                <span className="text-foreground/65">
                  Nothing yet. Until you choose, apps cannot chat with it.
                </span>
              ) : (
                <div className="flex flex-col gap-1">
                  {read.where && (
                    <span className="text-foreground/65">{read.where}:</span>
                  )}
                  <ul className="flex flex-col gap-0.5">
                    {read.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {read.more > 0 && (
                    <span className="text-foreground/65">
                      and {read.more} more
                    </span>
                  )}
                </div>
              )}
            </dd>
          </dl>

          <div className="flex flex-wrap items-center gap-2">
            {view.primary === "resume" ? (
              <>
                <Button
                  size="sm"
                  radius="md"
                  color="primary"
                  startContent={<Play className="h-3.5 w-3.5" />}
                  isLoading={resume.isPending}
                  onPress={() =>
                    resume.mutate({ agentUserId: s.agentUserId, paused: false })
                  }
                >
                  Resume
                </Button>
                {mayRow(false)}
              </>
            ) : (
              mayRow(true)
            )}
            <Button
              as={Link}
              href={agentHref(s.agentUserId)}
              size="sm"
              radius="md"
              variant="light"
              endContent={<ArrowUpRight className="h-3.5 w-3.5" />}
            >
              Open its page
            </Button>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
