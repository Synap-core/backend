"use client";

/**
 * One control on a space's Overview: open it to everyone on the pod, or close
 * it. Opening names the space and asks first (it shows its content to every
 * member); closing is direct and removes nobody. The pod's own spaces never
 * show it. Saved through trpc.workspaces.setPodVisibility, which writes that
 * one setting only.
 */

import { Switch, addToast } from "@heroui/react";
import { useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { personError } from "../../../../_lib/person-error";
import { ConfirmModal } from "../../../components/confirm-modal";
import { SectionCard } from "../../../components/section-card";
import { OPEN_TO_POD_CATALOGS } from "./open-to-pod-copy";

export function OpenToPod({
  ws,
}: {
  ws: { id: string; name: string; settings: Record<string, unknown> };
}) {
  const t = useT(OPEN_TO_POD_CATALOGS);
  const utils = trpc.useUtils();
  const [asking, setAsking] = useState(false);
  const mutation = trpc.workspaces.setPodVisibility.useMutation();
  if (ws.settings.systemSlug) return null;

  const seen = ws.settings.workspaceVisibility;
  if (seen === "private" || seen === "public_link")
    return (
      <SectionCard title={t("open.title")}>
        <p className="type-meta text-foreground/65">{t("open.locked")}</p>
      </SectionCard>
    );
  const isOpen = seen === "pod_visible" || seen === "pod_joinable";

  const send = async (open: boolean) => {
    try {
      const res = await mutation.mutateAsync({ workspaceId: ws.id, open });
      if (res.status === "proposed")
        addToast({ title: t("open.proposed", { name: ws.name }) });
      await utils.workspaces.adminGet.invalidate({ id: ws.id });
    } catch (err) {
      addToast({
        title: t("open.failed", { name: ws.name }),
        description: personError(err),
        color: "danger",
      });
    } finally {
      setAsking(false);
    }
  };

  return (
    <SectionCard title={t("open.title")} hint={t("open.hint")}>
      <div className="pt-1">
        <Switch
          size="sm"
          isSelected={isOpen}
          isDisabled={mutation.isPending}
          // HeroUI names the switch by its text child and drops `aria-label`.
          classNames={{ label: "sr-only" }}
          onValueChange={(on) => (on ? setAsking(true) : void send(false))}
        >
          {t("open.switch", { name: ws.name })}
        </Switch>
      </div>
      <ConfirmModal
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => void send(true)}
        title={t("open.confirm.title", { name: ws.name })}
        consequence={<p>{t("open.confirm.body", { name: ws.name })}</p>}
        confirmLabel={t("open.confirm.yes")}
        cancelLabel={t("open.confirm.no")}
        confirmColor="warning"
        isPending={mutation.isPending}
      />
    </SectionCard>
  );
}
