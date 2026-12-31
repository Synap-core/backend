"use client";

/**
 * "Change the owner" (founder, 15 Dec 2026): the owner names the person who
 * will own the pod; they get an email (or the owner sends the link), finish
 * their setup and accept, and only then does the pod change hands. The owner
 * stays as an admin. Two pieces, both the owner's, on Settings › Ownership:
 *   - `ChangeOwnerModal`: the email, the consequence in plain words, and the
 *     link when no email is known to have gone, with what is known of it;
 *   - `PendingOwnerChange`: the waiting change, with a new link to copy and
 *     a way to cancel it.
 * The pod is the rule (`workspaces.changeOwner`, owner only); this only asks.
 */

import {
  addToast,
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { Crown, Mail } from "lucide-react";
import { useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { CopyButton } from "../../../../_lib/copy-button";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { ResourceRow } from "../../../components/resource-row";
import { en, fr } from "./copy";
import type { InviteMailIssue } from "../../../../_lib/object/share/page-people-model";
import { inviteExpiry } from "../../../members/_lib/helpers";
import { personError } from "../../../../_lib/person-error";

const CATALOGS = { en, fr };

function inviteUrl(token: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/invite/${token}`;
}

export function ChangeOwnerModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const [email, setEmail] = useState("");
  const [result, setResult] = useState<{
    email: string;
    token: string;
    emailSent: boolean;
    emailError: string | null;
    emailIssue: InviteMailIssue;
  } | null>(null);

  const change = trpc.workspaces.changeOwner.useMutation({
    onSuccess: (data, vars) => {
      setResult({
        email: vars.email,
        token: data.token,
        emailSent: data.emailSent,
        emailError: data.emailError,
        emailIssue: data.emailIssue ?? "not_sent",
      });
      void utils.workspaces.ownerChange.invalidate();
    },
    onError: (err) => {
      redirectToLoginIfUnauthorized(err);
    },
  });

  function close() {
    setEmail("");
    setResult(null);
    change.reset();
    onClose();
  }

  const trimmed = email.trim();
  return (
    <Modal
      isOpen={isOpen}
      onClose={close}
      placement="center"
      size="md"
      isDismissable={!change.isPending}
      isKeyboardDismissDisabled={change.isPending}
    >
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1 border-b border-foreground/[0.06] px-6 py-4">
          <h2 className="type-body font-medium text-foreground">
            {t("owner.dialog.title")}
          </h2>
          <p className="type-meta text-foreground/80">
            {t("owner.dialog.lead")}
          </p>
        </ModalHeader>
        <ModalBody className="gap-3 px-6 py-4">
          {result ? (
            result.emailSent ? (
              <p className="type-meta text-foreground/80">
                {t("owner.dialog.sent", { email: result.email })}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="type-meta text-foreground/80">
                  {result.emailIssue === "not_sent"
                    ? t("owner.dialog.mail.not_sent", {
                        reason: result.emailError ?? "",
                      })
                    : t(`owner.dialog.mail.${result.emailIssue}`)}
                </p>
                <div className="flex items-center gap-2 rounded-md bg-foreground/[0.04] px-3 py-2 ring-1 ring-inset ring-foreground/10">
                  <span className="flex-1 truncate font-mono type-label text-foreground/65">
                    {inviteUrl(result.token)}
                  </span>
                  <CopyButton
                    text={inviteUrl(result.token)}
                    label={t("owner.dialog.copy")}
                  />
                </div>
              </div>
            )
          ) : (
            <>
              <p className="type-meta text-foreground/65">
                {t("owner.dialog.how")}
              </p>
              <Input
                label={t("owner.dialog.email")}
                type="email"
                value={email}
                onValueChange={setEmail}
                radius="md"
                variant="flat"
                autoFocus
                startContent={
                  <Mail className="h-3.5 w-3.5 text-foreground/40" />
                }
                isDisabled={change.isPending}
                isInvalid={change.isError}
                errorMessage={
                  change.error ? personError(change.error) : undefined
                }
              />
            </>
          )}
        </ModalBody>
        <ModalFooter className="border-t border-foreground/[0.06] px-6 py-3">
          <Button
            variant="flat"
            radius="md"
            size="sm"
            onPress={close}
            isDisabled={change.isPending}
          >
            {result ? t("owner.dialog.done") : t("owner.dialog.cancel")}
          </Button>
          {!result ? (
            <Button
              color="primary"
              variant="solid"
              radius="md"
              size="sm"
              isDisabled={!trimmed}
              isLoading={change.isPending}
              onPress={() => change.mutate({ email: trimmed })}
            >
              {change.isPending
                ? t("owner.dialog.sending")
                : t("owner.dialog.send")}
            </Button>
          ) : null}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** The waiting change of owner: a new link to copy, or cancel it. */
export function PendingOwnerChange({
  pending,
}: {
  pending: { id: string; email: string; expiresAt: Date | string };
}) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const failed = (
    title: string,
    err: { message: string; data?: { code?: string | null } | null }
  ) => {
    if (redirectToLoginIfUnauthorized(err)) return;
    addToast({
      title,
      description: personError(err),
      color: "danger",
    });
  };
  const regenerate = trpc.workspaces.regenerateInvite.useMutation({
    onSuccess: async ({ token }) => {
      try {
        await navigator.clipboard.writeText(inviteUrl(token));
        addToast({ title: t("owner.pending.copied"), color: "default" });
      } catch {
        addToast({ title: t("owner.pending.copyFailed"), color: "danger" });
      }
      void utils.workspaces.ownerChange.invalidate();
    },
    onError: (err) => failed(t("owner.pending.linkFailed"), err),
  });
  const revoke = trpc.workspaces.revokeInvite.useMutation({
    onSuccess: () => {
      addToast({ title: t("owner.pending.revoked"), color: "default" });
      void utils.workspaces.ownerChange.invalidate();
    },
    onError: (err) => failed(t("owner.pending.revokeFailed"), err),
  });

  return (
    <ResourceRow
      Icon={Crown}
      primary={pending.email}
      secondary={t("owner.pending", {
        expiry: inviteExpiry(pending.expiresAt),
      })}
      wrap
      actions={
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="flat"
            radius="md"
            isLoading={regenerate.isPending}
            onPress={() => regenerate.mutate({ id: pending.id })}
          >
            {t("owner.pending.copy")}
          </Button>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            color="danger"
            isLoading={revoke.isPending}
            onPress={() => revoke.mutate({ id: pending.id })}
          >
            {t("owner.pending.revoke")}
          </Button>
        </div>
      }
    />
  );
}
