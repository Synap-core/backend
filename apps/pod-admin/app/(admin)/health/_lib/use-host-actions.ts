"use client";

/**
 * The host-action door as a page uses it (Pod health, Storage): send ONE
 * request at a time through `podHealth.requestAction` (the host engine takes
 * it; the console never runs a host command), say a refusal in a toast, and
 * read the pod's health again once the request settled.
 */
import { addToast } from "@heroui/react";
import { useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { HEALTH_CATALOGS } from "./copy";
import { actionErrorText, type HostAction } from "./health-model";

export interface HostActionHandlers {
  onHostAction: (action: HostAction, service?: string) => void;
  /** The action whose request is being sent right now, if any. */
  sendingAction: HostAction | null;
}

export function useHostActions(): HostActionHandlers {
  const t = useT(HEALTH_CATALOGS);
  const utils = trpc.useUtils();
  const [sending, setSending] = useState<HostAction | null>(null);
  const request = trpc.podHealth.requestAction.useMutation({
    onSettled: () => {
      setSending(null);
      void utils.podHealth.get.invalidate();
    },
    onError: (err) =>
      addToast({
        title: t("error.title"),
        description: actionErrorText(t, err.message),
        color: "danger",
      }),
  });
  return {
    sendingAction: sending,
    onHostAction: (action, service) => {
      setSending(action);
      request.mutate({ action, ...(service ? { service } : {}) });
    },
  };
}
