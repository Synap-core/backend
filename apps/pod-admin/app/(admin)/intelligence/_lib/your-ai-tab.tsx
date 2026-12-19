"use client";

/**
 * Your AI (the default tab of `/intelligence`): the signed-in person's own
 * Synap AI. Connected / Not connected / Paused (`synapAi.status`, the chat
 * gate's own read), the provider it runs on (`synapAi.runsOn`, the run
 * choice's read) and what it may read (its key's live grants). The one
 * action: choose what it may do (the ONE access chooser,
 * `AgentAccessChooser`, on its key: presets first, the kind-by-kind rows only
 * under Customise), or Resume when it is paused. Its own page is the personal
 * agent's (`/agents/[id]`).
 *
 * Apps link here when they refuse a chat because Synap AI is not connected
 * (`SYNAP_AI_CONSOLE_PATH`), and so does the Keys drawer of its key.
 */

import { addToast, Button } from "@heroui/react";
import { ArrowUpRight, Play, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { agentHref } from "../../../../lib/console-nav";
import { readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import { permissionLabel } from "../../../oauth/consent/consent-model";
import { ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import { AgentAccessChooser } from "../../../_lib/access/agent-access-chooser";
import { runsOnLine, whatItMayRead, yourAiView } from "./intelligence-model";

export function YourAiTab() {
  const utils = trpc.useUtils();
  const status = trpc.synapAi.status.useQuery(undefined, { staleTime: 30_000 });
  const runsOn = trpc.synapAi.runsOn.useQuery(undefined, { staleTime: 30_000 });
  const [choosing, setChoosing] = useState(false);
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
          message={`Couldn't read where your Synap AI stands. ${status.error?.message ?? ""}`.trim()}
          onRetry={() => void status.refetch()}
        />
      </SectionCard>
    );

  const s = status.data;
  const view = yourAiView(s);
  const read = whatItMayRead(s.grants, permissionLabel);
  const chooseButton = (primary: boolean) => (
    <Button
      size="sm"
      radius="md"
      color={primary ? "primary" : "default"}
      variant={primary ? "solid" : "flat"}
      startContent={<ShieldCheck className="h-3.5 w-3.5" />}
      onPress={() => setChoosing(true)}
    >
      Choose what it may do
    </Button>
  );

  return (
    <div className="flex flex-col gap-6">
      <SectionCard
        title="Synap AI"
        hint="Your own AI: what apps chat with when they act for you"
        actions={
          <StatusPill kind={view.status.kind} label={view.status.label} />
        }
      >
        <div className="flex flex-col gap-4">
          <p className="text-[13px] text-foreground/80">{view.sentence}</p>

          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[10rem_1fr]">
            <dt className="text-[12px] text-foreground/65">Runs on</dt>
            <dd className="text-[12.5px] text-foreground">
              {runsOn.isLoading ? (
                <span className="text-foreground/65">Reading…</span>
              ) : runsOn.isError || !runsOn.data ? (
                <span className="flex flex-wrap items-center gap-2 text-status-down">
                  Couldn&apos;t read the provider it runs on.
                  <Button
                    size="sm"
                    variant="light"
                    radius="md"
                    onPress={() => void runsOn.refetch()}
                  >
                    Retry
                  </Button>
                </span>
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
                {chooseButton(false)}
              </>
            ) : (
              chooseButton(true)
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

      <AgentAccessChooser
        isOpen={choosing}
        keyId={s.keyId}
        agentUserId={s.agentUserId}
        name="Synap AI"
        grants={s.grants}
        onClose={() => {
          setChoosing(false);
          void utils.synapAi.status.invalidate();
        }}
      />
    </div>
  );
}
