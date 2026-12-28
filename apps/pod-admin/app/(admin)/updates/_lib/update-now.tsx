"use client";

/**
 * The ONE door that asks the host to update the pod (the normal layout's card
 * and the lab's card both use it): a press opens a confirm that says what
 * happens, and only its confirm sends the request. Also the line that answers
 * it, where a refusal always says who can help.
 */
import { Button } from "@heroui/react";
import type { TFunction } from "@synap-core/types/i18n";
import { useState } from "react";
import { formatRelative } from "../../../../lib/format";
import { ConfirmModal } from "../../components/confirm-modal";
import type { en } from "./copy";
import type { UpdateNowState } from "./updates-model";

type T = TFunction<typeof en>;

export function updateNowLine(
  t: T,
  s: UpdateNowState,
  cpLinked: boolean
): string | null {
  const when = "at" in s && s.at ? formatRelative(s.at) : "";
  switch (s.kind) {
    case "idle":
      return null;
    case "waiting":
      return t("now.waiting");
    case "busy":
      return t("now.busy");
    case "started":
      return t("now.started", { when });
    case "refused":
      // Every refusal names who can help: the team that looks after a linked
      // pod, else whoever runs the server. The pod sends no name or address.
      return `${t(`now.refused.${s.reason}`, { when })} ${t(
        cpLinked ? "now.refused.help.managed" : "now.refused.help.host"
      )}`;
    case "failed":
      return t("now.failed", { when });
  }
}

export function UpdateNowButton({
  t,
  blocked,
  sending,
  onConfirm,
  channel,
  primary = false,
}: {
  t: T;
  blocked: boolean;
  sending: boolean;
  /** Runs only after the person confirmed. */
  onConfirm: () => void;
  /** The channel's name, as the person reads it. */
  channel: string;
  primary?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant={primary ? "solid" : "flat"}
        color={primary ? "primary" : "default"}
        className="w-fit"
        isDisabled={blocked}
        isLoading={sending}
        onPress={() => setConfirming(true)}
      >
        {t("now.run")}
      </Button>
      <ConfirmModal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onConfirm();
        }}
        title={t("now.confirm.title")}
        consequence={<p>{t("now.confirm.body", { channel })}</p>}
        confirmLabel={t("now.run")}
        confirmColor="primary"
        cancelLabel={t("now.confirm.cancel")}
      />
    </>
  );
}
