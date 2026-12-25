"use client";

/**
 * "Your Synap AI has no access yet" — the one banner of Permissions' home,
 * drawn only when the viewer's own Synap AI is not connected (`synapAi.status`,
 * the chat gate's own read: a failed or loading read draws nothing here, the
 * agent's page says it). Its action gives the AI's key Normal (the preset
 * every new AI starts with, the chooser's own default: `defaultConnectGrants`)
 * through the one writer of an AI's grant (`useAgentGrants`: the agent door
 * `access.change`, with the proof of presence). The tap connects, it does not
 * edit: Customise is the door to its page's May do, where access is set.
 */

import { addToast, Button } from "@heroui/react";
import { Sparkles } from "lucide-react";
import Link from "next/link";
import { agentAccessHref } from "../../../../lib/console-nav";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import { useAgentGrants } from "../../../_lib/access/use-agent-grants";
import { defaultConnectGrants } from "../../../_lib/access/agent-access-model";
import { PERMISSIONS_CATALOGS } from "./copy";

export function SynapAiBanner() {
  const t = useT(PERMISSIONS_CATALOGS);
  const utils = trpc.useUtils();
  const status = trpc.synapAi.status.useQuery(undefined, { staleTime: 30_000 });
  const writer = useAgentGrants();
  async function connect(keyId: string, agentUserId: string) {
    try {
      await writer.save({
        agentUserId,
        keyId,
        grants: defaultConnectGrants(),
      });
      addToast({ title: t("banner.connected"), color: "default" });
    } catch (err) {
      const e = err as { message?: string; data?: { code?: string | null } };
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: t("banner.failed"),
        description: readableError(e.message ?? "") ?? undefined,
        color: "danger",
      });
    } finally {
      void utils.synapAi.status.invalidate();
      void utils.access.list.invalidate();
      void utils.signals.invalidate();
    }
  }
  const s = status.data;
  // Connected, paused (its page says so) or not read: nothing to say here.
  if (!s || s.connected || s.paused) return null;
  return (
    <div
      role="status"
      className="mb-6 flex flex-wrap items-center gap-3 rounded-xl bg-warning/10 px-4 py-3 ring-1 ring-inset ring-warning/30"
    >
      <span
        aria-hidden
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--synap-ai)] text-[var(--synap-ai-foreground)]"
      >
        <Sparkles className="h-3.5 w-3.5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="text-[13px] font-medium text-foreground">
          {t("banner.title")}
        </p>
        <p className="text-[12.5px] text-foreground/70">{t("banner.body")}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="sm"
          radius="md"
          variant="flat"
          isLoading={writer.isPending}
          onPress={() => void connect(s.keyId, s.agentUserId)}
        >
          {t("banner.connect")}
        </Button>
        <Button
          as={Link}
          href={agentAccessHref(s.agentUserId)}
          size="sm"
          radius="md"
          variant="light"
        >
          {t("banner.customise")}
        </Button>
      </div>
    </div>
  );
}
