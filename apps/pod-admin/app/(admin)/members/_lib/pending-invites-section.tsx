"use client";

/**
 * Pending invites — sent, not yet accepted. Each row copies a NEW link or
 * revokes it. The pod keeps only a digest of a link's token (decision B2), so
 * an old link cannot be shown again: "Copy a new link" mints one
 * (`regenerateInvite`), and the link already sent keeps working. When the
 * browser refuses the clipboard, the new link shows under the row. The section
 * hides itself when nothing is pending.
 */

import { addToast, Button } from "@heroui/react";
import { Check, Clock, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { resolveMemberRoleLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { en, fr } from "./copy";
import { inviteExpiry } from "./helpers";
import { inviteUrl, NewInviteLink } from "./invite-link";
import { personError } from "../../../_lib/person-error";

const CATALOGS = { en, fr };

export function PendingInvitesSection() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const invitesQuery = trpc.workspaces.listInvites.useQuery(
    { type: "pod" },
    { staleTime: 30_000 }
  );

  useEffect(() => {
    if (invitesQuery.isError) {
      redirectToLoginIfUnauthorized(invitesQuery.error);
    }
  }, [invitesQuery.isError, invitesQuery.error]);
  const isAuthRedirecting = invitesQuery.error?.data?.code === "UNAUTHORIZED";

  const revokeMutation = trpc.workspaces.revokeInvite.useMutation({
    onSuccess: () => {
      void invitesQuery.refetch();
      addToast({ title: t("invites.revoked"), color: "default" });
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: t("invites.revokeFailed"),
        description: personError(e),
        color: "danger",
      });
    },
  });

  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** A new link the clipboard refused, shown under its row. */
  const [shown, setShown] = useState<{ id: string; url: string } | null>(null);
  const copyTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  function markCopied(id: string) {
    setCopiedId(id);
    const prev = copyTimers.current.get(id);
    if (prev) clearTimeout(prev);
    copyTimers.current.set(
      id,
      setTimeout(() => setCopiedId(null), 2000)
    );
  }

  const regenerateMutation = trpc.workspaces.regenerateInvite.useMutation({
    onSuccess: async ({ id, token }) => {
      void invitesQuery.refetch();
      const url = inviteUrl(token);
      try {
        await navigator.clipboard.writeText(url);
        setShown(null);
        markCopied(id);
        addToast({
          title: t("invites.copied"),
          description: t("invites.copied.hint"),
          color: "default",
        });
      } catch {
        // Not a failure to report: iOS only copies inside a tap. The link is
        // under the row, with a Copy button of its own.
        setShown({ id, url });
      }
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: t("invites.linkFailed"),
        description: personError(e),
        color: "danger",
      });
    },
  });

  // A change of owner (role `owner`) is the owner's, shown with the pod
  // admins ("Change the owner"), never as an ordinary invite here.
  const pending = (invitesQuery.data ?? []).filter(
    (inv) => inv.role !== "owner"
  );

  if (!invitesQuery.isLoading && !isAuthRedirecting && pending.length === 0)
    return null;

  return (
    <SectionCard
      title={t("invites.title")}
      hint={t("invites.hint")}
      actions={
        pending.length > 0 ? (
          <span className="type-label tabular text-foreground/65">
            {t("invites.count", { n: pending.length })}
          </span>
        ) : null
      }
    >
      {invitesQuery.isLoading || isAuthRedirecting ? (
        <ResourceRowSkeleton count={1} />
      ) : invitesQuery.isError ? (
        <ResourceRowError
          message={t("invites.loadFailed")}
          onRetry={() => void invitesQuery.refetch()}
        />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {pending.map((inv) => (
            <div key={inv.id}>
              <ResourceRow
                Icon={Clock}
                primary={inv.email}
                secondary={`${inv.spaces ? t("invites.spaces", { n: inv.spaces.length }) : resolveMemberRoleLabel(inv.role, locale)} · ${inviteExpiry(inv.expiresAt)}`}
                status={{ kind: "unknown", label: t("invites.pending") }}
                actions={
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="flat"
                      radius="md"
                      isLoading={
                        regenerateMutation.isPending &&
                        regenerateMutation.variables?.id === inv.id
                      }
                      startContent={
                        copiedId === inv.id ? (
                          <Check className="h-3.5 w-3.5 text-status-healthy" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )
                      }
                      onPress={() => regenerateMutation.mutate({ id: inv.id })}
                    >
                      {t("invites.copy")}
                    </Button>
                    <Button
                      size="sm"
                      variant="flat"
                      radius="md"
                      color="danger"
                      isLoading={
                        revokeMutation.isPending &&
                        revokeMutation.variables?.id === inv.id
                      }
                      onPress={() => revokeMutation.mutate({ id: inv.id })}
                    >
                      {t("invites.revoke")}
                    </Button>
                  </div>
                }
              />
              {shown?.id === inv.id ? (
                <NewInviteLink url={shown.url} note={t("invites.show")} />
              ) : null}
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}
