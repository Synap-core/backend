"use client";

/**
 * A person's ⋯ menu, a pod admin's: reset their password, revoke every key
 * they hold, remove them from the pod. The last two confirm, naming what
 * they cut. On one's own page they are shown, unavailable, with why: the pod
 * refuses them anyway (`adminRevokeAllForUser`, `removeFromPod`).
 */

import {
  addToast,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { personError } from "../../../_lib/person-error";
import { ConfirmModal } from "../../components/confirm-modal";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function PersonMoreMenu({
  userId,
  name,
  email,
  isSelf,
  onRemoved,
}: {
  userId: string;
  name: string;
  email: string | null;
  isSelf: boolean;
  onRemoved: () => void;
}) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  // One slot, so only one confirm can be open.
  const [confirm, setConfirm] = useState<null | "revoke" | "remove">(null);
  const who = email ?? name;

  const failed = (
    title: string,
    err: Parameters<typeof redirectToLoginIfUnauthorized>[0]
  ) => {
    if (redirectToLoginIfUnauthorized(err)) return;
    addToast({
      title,
      description: personError(err),
      color: "danger",
    });
  };
  const reset = trpc.system.resetUserPassword.useMutation({
    onSuccess: () =>
      addToast({
        title: t("person.reset.sent", { email: who }),
        color: "default",
      }),
    onError: (err) => failed(t("person.reset.failed"), err),
  });
  const revoke = trpc.apiKeys.adminRevokeAllForUser.useMutation({
    onSuccess: (res) => {
      void utils.apiKeys.adminListAll.invalidate();
      addToast({
        title: t("person.revoke.done", { n: res.revokedCount }),
        color: "default",
      });
      setConfirm(null);
    },
    onError: (err) => failed(t("person.revoke.failed"), err),
  });
  const remove = trpc.workspaces.removeFromPod.useMutation({
    onSuccess: () => {
      void utils.workspaces.listPodMembers.invalidate();
      void utils.workspaces.listInvites.invalidate();
      void utils.access.list.invalidate();
      addToast({
        title: t("person.remove.done", { email: who }),
        color: "default",
      });
      setConfirm(null);
      onRemoved();
    },
    onError: (err) => {
      failed(t("person.remove.failed"), err);
      setConfirm(null);
    },
  });

  return (
    <>
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            size="sm"
            radius="md"
            variant="light"
            isIconOnly
            aria-label={t("person.more", { name })}
            data-person-more=""
          >
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("person.more", { name })}
          disabledKeys={isSelf ? ["revoke", "remove"] : []}
          onAction={(key) => {
            if (key === "reset")
              reset.mutate({ mode: "single", userId: userId });
            else if (key === "revoke") setConfirm("revoke");
            else if (key === "remove") setConfirm("remove");
          }}
        >
          <DropdownItem key="reset">{t("person.reset")}</DropdownItem>
          <DropdownItem
            key="revoke"
            className="text-danger"
            color="danger"
            description={isSelf ? t("person.revoke.self") : undefined}
          >
            {t("person.revoke")}
          </DropdownItem>
          <DropdownItem
            key="remove"
            className="text-danger"
            color="danger"
            description={isSelf ? t("person.remove.self") : undefined}
          >
            {t("person.remove")}
          </DropdownItem>
        </DropdownMenu>
      </Dropdown>

      <ConfirmModal
        isOpen={confirm === "revoke"}
        onClose={() => setConfirm(null)}
        onConfirm={() => revoke.mutate({ userId })}
        title={t("person.revoke.title", { email: who })}
        consequence={
          <>
            <p>{t("person.revoke.body")}</p>
            <p className="mt-2">{t("person.revoke.keeps")}</p>
          </>
        }
        confirmLabel={t("person.revoke")}
        isPending={revoke.isPending}
      />
      <ConfirmModal
        isOpen={confirm === "remove"}
        onClose={() => setConfirm(null)}
        onConfirm={() => remove.mutate({ userId })}
        title={t("person.remove.title", { email: who })}
        consequence={
          <>
            <p>{t("person.remove.body")}</p>
            <p className="mt-2">{t("person.remove.keeps")}</p>
          </>
        }
        confirmLabel={t("person.remove.confirm")}
        isPending={remove.isPending}
      />
    </>
  );
}
