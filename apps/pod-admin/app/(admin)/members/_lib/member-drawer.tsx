"use client";

/**
 * One member's detail: role, every space membership (each with its own
 * exit to the app and, for a seat that is not an owner's, its removal — a
 * space's members are managed here, not on the space page), and the admin
 * actions — reset password, revoke
 * all keys, remove from the pod. Self-actions are blocked here AND by the
 * pod (`adminRevokeAllForUser` / `removeFromPod` refuse the caller).
 */

import { addToast, Avatar, Button, Chip, Tooltip } from "@heroui/react";
import {
  ArrowRight,
  Ban,
  KeyRound,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserMinus,
} from "lucide-react";
import { resolveMemberRoleLabel } from "@synap-core/types/vocabulary";
import { useState, type ReactNode } from "react";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { formatRelative } from "../../../../lib/format";
import { consolePath } from "@synap-core/types/console";
import { useOperatorEmail } from "../../components/admin-shell";
import { ConfirmModal } from "../../components/confirm-modal";
import { DetailDrawer } from "../../components/detail-drawer";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import type { PodMember } from "./helpers";
import { usePodRoles } from "./use-pod-roles";
import { personError } from "../../../_lib/person-error";

const CATALOGS = { en, fr };

/**
 * The door from a membership row to that space's page here. 40px target,
 * because 24px was not a real one.
 */
function WorkspaceExit({ workspaceId }: { workspaceId: string }) {
  const href = consolePath({ page: "space", id: workspaceId });
  if (href === null) return null;
  return (
    <Button
      as="a"
      href={href}
      isIconOnly
      size="sm"
      radius="full"
      variant="light"
      aria-label="Open this space"
      className="h-10 w-10 min-w-10 text-foreground/65 hover:text-foreground"
    >
      <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
    </Button>
  );
}

/** A role is a label, not a health state, so it never borrows a status tone. */
function RoleChip({ label }: { label: string }) {
  return (
    <Chip
      size="sm"
      radius="sm"
      variant="flat"
      classNames={{
        base: "bg-foreground/[0.06]",
        content: "text-[11px] font-medium text-foreground/80",
      }}
    >
      {label}
    </Chip>
  );
}

export function MemberDrawer({
  member,
  isOpen,
  onClose,
}: {
  member: PodMember | null;
  /** Kept for the page's call; the pod role is read here (`usePodRoles`). */
  isPodAdmin: boolean;
  isOpen: boolean;
  onClose: () => void;
}) {
  const operatorEmail = useOperatorEmail();
  const utils = trpc.useUtils();
  // One slot, so only one confirm can be open — a revoke in flight can never
  // render the remove dialog already spinning (see ConfirmModal `isPending`).
  const [confirm, setConfirm] = useState<null | "revoke" | "remove">(null);
  const [leaving, setLeaving] = useState<
    PodMember["workspaces"][number] | null
  >(null);

  const isSelf = !!operatorEmail && operatorEmail === member?.email;
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  // The pod role (Owner / Admin / Member) and whether the reader owns the
  // pod: only the owner makes or removes a pod admin (founder, 15 Dec 2026).
  const { roleOf, viewerIsOwner } = usePodRoles();
  const podRole = member ? roleOf(member.id) : "member";
  const podRoleLabel =
    podRole === "member"
      ? t("badge.member")
      : resolveMemberRoleLabel(podRole, locale);

  const setPodAdmin = trpc.workspaces.setPodAdmin.useMutation({
    onSuccess: (_res, vars) => {
      void utils.workspaces.listMembers.invalidate();
      void utils.workspaces.listPodMembers.invalidate();
      const name = member?.name ?? member?.email ?? "";
      addToast({
        title: vars.admin
          ? t("admin.made", { name })
          : t("admin.removed", { name }),
        color: "default",
      });
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: t("owner.failed"),
        description: personError(err),
        color: "danger",
      });
    },
  });

  const resetMutation = trpc.system.resetUserPassword.useMutation({
    onSuccess: () => {
      addToast({
        title: "Password reset",
        description: `Reset sent to ${member?.email}.`,
        color: "default",
      });
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Reset failed",
        description: personError(err),
        color: "danger",
      });
    },
  });

  const revokeKeysMutation = trpc.apiKeys.adminRevokeAllForUser.useMutation({
    onSuccess: (res) => {
      void utils.apiKeys.adminListAll.invalidate();
      addToast({
        title: "Keys revoked",
        description: `${res.revokedCount} key${res.revokedCount === 1 ? "" : "s"} revoked.`,
        color: "default",
      });
      setConfirm(null);
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Revoke failed",
        description: personError(err),
        color: "danger",
      });
    },
  });

  const removeMutation = trpc.workspaces.removeFromPod.useMutation({
    onSuccess: () => {
      void utils.workspaces.listPodMembers.invalidate();
      void utils.workspaces.adminListAll.invalidate();
      void utils.workspaces.listInvites.invalidate();
      addToast({
        title: "User removed",
        description: `${member?.email} has been removed from the pod.`,
        color: "default",
      });
      setConfirm(null);
      onClose();
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Remove failed",
        description: personError(err),
        color: "danger",
      });
      setConfirm(null);
    },
  });

  const leaveMutation = trpc.workspaces.removeMember.useMutation({
    onSuccess: (_res, vars) => {
      void utils.workspaces.listMembers.invalidate({
        workspaceId: vars.workspaceId,
      });
      void utils.workspaces.listPodMembers.invalidate();
      addToast({ title: t("seat.removed"), color: "default" });
      setLeaving(null);
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: t("owner.failed"),
        description: personError(err),
        color: "danger",
      });
    },
  });

  return (
    <DetailDrawer
      isOpen={isOpen}
      onClose={onClose}
      title={member?.name ?? member?.email ?? "—"}
      subtitle={
        member ? <span className="font-mono">{member.email}</span> : undefined
      }
      headerAccessory={
        <Avatar
          src={member?.avatarUrl ?? undefined}
          name={member?.name ?? member?.email ?? "?"}
          size="md"
          radius="md"
          classNames={{ base: "shrink-0" }}
        />
      }
    >
      {member ? (
        <div className="flex flex-col gap-5">
          {/* Identity */}
          <div className="flex flex-wrap items-center gap-2">
            <RoleChip label={podRoleLabel} />
          </div>

          {/* Space memberships */}
          <div>
            <h4 className="mb-2 text-[12px] font-medium text-foreground">
              Spaces ({member.workspaces.length})
            </h4>
            <div className="flex flex-col gap-1.5">
              {member.workspaces.map((ws) => (
                <div
                  key={ws.id}
                  className="flex items-center justify-between gap-3 rounded-md border border-foreground/[0.06] bg-foreground/[0.02] px-3 py-2"
                >
                  <span className="min-w-0 truncate text-[12.5px] font-medium text-foreground">
                    {ws.name}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <RoleChip label={resolveMemberRoleLabel(ws.role, locale)} />
                    <span className="tabular text-[11px] text-foreground/65">
                      {formatRelative(ws.joinedAt)}
                    </span>
                    <WorkspaceExit workspaceId={ws.id} />
                    {ws.role !== "owner" ? (
                      <Button
                        isIconOnly
                        size="sm"
                        radius="full"
                        variant="light"
                        aria-label={t("seat.remove", { space: ws.name })}
                        className="h-10 w-10 min-w-10 text-foreground/65 hover:text-status-down"
                        onPress={() => setLeaving(ws)}
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Actions */}
          <div className="border-t border-foreground/[0.06] pt-4">
            <h4 className="mb-2 text-[12px] font-medium text-foreground">
              Actions
            </h4>
            <div className="flex flex-col gap-2">
              {viewerIsOwner && !isSelf && podRole !== "owner" ? (
                <Button
                  variant="flat"
                  size="sm"
                  radius="md"
                  startContent={
                    podRole === "admin" ? (
                      <ShieldOff className="h-3.5 w-3.5" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    )
                  }
                  isLoading={setPodAdmin.isPending}
                  className="justify-start text-[12.5px]"
                  onPress={() =>
                    member &&
                    setPodAdmin.mutate({
                      userId: member.id,
                      admin: podRole !== "admin",
                    })
                  }
                >
                  {podRole === "admin" ? t("admin.remove") : t("admin.make")}
                </Button>
              ) : null}
              <Button
                variant="flat"
                size="sm"
                radius="md"
                startContent={<KeyRound className="h-3.5 w-3.5" />}
                isDisabled={resetMutation.isPending}
                isLoading={resetMutation.isPending}
                className="justify-start text-[12.5px]"
                onPress={() =>
                  member &&
                  resetMutation.mutate({ mode: "single", userId: member.id })
                }
              >
                Reset password
              </Button>

              <SelfGuard
                isSelf={isSelf}
                reason="You can't revoke your own keys here."
              >
                <Button
                  variant="flat"
                  size="sm"
                  radius="md"
                  color="danger"
                  isDisabled={isSelf}
                  startContent={<Ban className="h-3.5 w-3.5" />}
                  className="w-full justify-start text-[12.5px]"
                  onPress={() => setConfirm("revoke")}
                >
                  Revoke all keys
                </Button>
              </SelfGuard>

              <SelfGuard isSelf={isSelf} reason="You can't remove yourself.">
                <Button
                  variant="flat"
                  size="sm"
                  radius="md"
                  color="danger"
                  isDisabled={isSelf}
                  startContent={<Trash2 className="h-3.5 w-3.5" />}
                  className="w-full justify-start text-[12.5px]"
                  onPress={() => setConfirm("remove")}
                >
                  Remove from pod
                </Button>
              </SelfGuard>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmModal
        isOpen={Boolean(leaving && member)}
        onClose={() => setLeaving(null)}
        onConfirm={() => {
          if (member && leaving)
            leaveMutation.mutate({
              workspaceId: leaving.id,
              userId: member.id,
            });
        }}
        title={t("seat.title", { space: leaving?.name ?? "" })}
        consequence={t("seat.consequence", {
          name: member?.name ?? member?.email ?? "",
        })}
        confirmLabel={t("seat.confirm")}
        isPending={leaveMutation.isPending}
      />

      <ConfirmModal
        isOpen={confirm === "revoke" && Boolean(member)}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (member) revokeKeysMutation.mutate({ userId: member.id });
        }}
        title={`Revoke every key ${member?.email ?? "this person"} holds?`}
        consequence={
          <>
            <p>
              Every active API key this person created stops working immediately
              — scripts, CLIs and apps that use them will fail.
            </p>
            <p className="mt-2">
              They keep their account, their sign-in and their workspaces, and
              can create new keys afterwards. Agents they connected hold their
              own keys: disconnect those from Agents.
            </p>
          </>
        }
        confirmLabel="Revoke all keys"
        isPending={revokeKeysMutation.isPending}
      />

      <ConfirmModal
        isOpen={confirm === "remove" && Boolean(member)}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (member) removeMutation.mutate({ userId: member.id });
        }}
        title={`Remove ${member?.email ?? "this person"}?`}
        consequence={
          <>
            <p>
              This removes them from all workspaces and deletes their pod
              account. This cannot be undone.
            </p>
            <p className="mt-2">
              They can be re-invited with the same email afterwards, and the
              data they created stays on the pod.
            </p>
          </>
        }
        confirmLabel="Remove user"
        isPending={removeMutation.isPending}
      />
    </DetailDrawer>
  );
}

/**
 * A self-action is shown disabled with the reason on hover, never hidden: the
 * pod refuses it anyway, and a missing button reads as a missing feature.
 */
function SelfGuard({
  isSelf,
  reason,
  children,
}: {
  isSelf: boolean;
  reason: string;
  children: ReactNode;
}) {
  if (!isSelf) return <>{children}</>;
  return (
    <Tooltip content={reason}>
      <span className="block">{children}</span>
    </Tooltip>
  );
}
