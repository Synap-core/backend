"use client";

/**
 * "Your Synap AI has no access yet" — the one banner of Permissions' home,
 * drawn only when the viewer's own Synap AI is not connected (`synapAi.status`,
 * the chat gate's own read: a failed or loading read draws nothing here, the
 * agent's page says it). Its action gives the AI's key the Standard role
 * (the preset every new agent starts with) through the one key-grant writer
 * (`apiKeys.setGrants`, with the proof of presence); Customise opens its page
 * in Agents, where what it may do is chosen area by area.
 */

import { addToast, Button } from "@heroui/react";
import { Sparkles } from "lucide-react";
import Link from "next/link";
import { aiDefaultCapabilities } from "@synap-core/types/grants";
import { agentHref } from "../../../../lib/console-nav";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import { useSetKeyGrants } from "../../../_lib/presence/use-sensitive-actions";
import { PERMISSIONS_CATALOGS } from "./copy";

export function SynapAiBanner() {
  const t = useT(PERMISSIONS_CATALOGS);
  const utils = trpc.useUtils();
  const status = trpc.synapAi.status.useQuery(undefined, { staleTime: 30_000 });
  const connect = useSetKeyGrants({
    onSuccess: () => {
      addToast({ title: t("banner.connected"), color: "default" });
      void utils.synapAi.status.invalidate();
      void utils.access.list.invalidate();
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: t("banner.failed"),
        description: readableError(e.message) ?? undefined,
        color: "danger",
      });
    },
  });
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
          isLoading={connect.isPending}
          onPress={() =>
            connect.mutate({
              keyId: s.keyId,
              grants: [{ permissions: aiDefaultCapabilities() }],
            })
          }
        >
          {t("banner.connect")}
        </Button>
        <Button
          as={Link}
          href={agentHref(s.agentUserId)}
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
