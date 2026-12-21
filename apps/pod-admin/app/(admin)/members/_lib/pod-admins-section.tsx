"use client";

/**
 * Pod admins — the humans who own or administer the pod-admin workspace, so
 * may sign in to this console. Read from that workspace's member list
 * (`usePodRoles`); each row opens the shared member drawer with the full
 * workspace breakdown. The owner comes first, marked Owner.
 *
 * For the owner only (founder, 15 Dec 2026): "Change the owner", and the
 * waiting change with a new link to copy and a way to cancel it.
 */

import { Button, useDisclosure } from "@heroui/react";
import { ShieldCheck } from "lucide-react";
import { resolveMemberRoleLabel } from "@synap-core/types/vocabulary";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import type { PodMember } from "./helpers";
import { ChangeOwnerModal, PendingOwnerChange } from "./owner-change";
import { usePodRoles } from "./use-pod-roles";

const CATALOGS = { en, fr };

export function PodAdminsSection({
  podMembers,
  onOpenMember,
}: {
  podMembers: PodMember[] | undefined;
  onOpenMember: (member: PodMember, isPodAdmin: boolean) => void;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const changeOwner = useDisclosure();
  const { admins, isLoading, isError, retry, viewerIsOwner, pendingOwnerChange } =
    usePodRoles();

  return (
    <SectionCard
      title="Pod admins"
      hint="People who can sign in to this console"
      count={isLoading || isError ? undefined : admins.length}
      actions={
        viewerIsOwner && !pendingOwnerChange ? (
          <Button
            size="sm"
            variant="flat"
            radius="md"
            onPress={changeOwner.onOpen}
          >
            {t("owner.change")}
          </Button>
        ) : null
      }
    >
      {isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : isError ? (
        <ResourceRowError
          message="Couldn't load pod admins."
          onRetry={retry}
        />
      ) : admins.length === 0 ? (
        <ResourceRowEmpty message="No pod admins yet — invite one above." />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {viewerIsOwner && pendingOwnerChange ? (
            <PendingOwnerChange pending={pendingOwnerChange} />
          ) : null}
          {admins.map((admin) => {
            // Look up full workspace breakdown from the shared pod members query.
            const fullMember = podMembers?.find((m) => m.id === admin.id) ?? {
              id: admin.id,
              email: admin.email,
              name: admin.name,
              avatarUrl: admin.avatarUrl,
              primaryRole: admin.role as PodMember["primaryRole"],
              workspaceCount: 0,
              workspaces: [],
            };
            return (
              <div
                key={admin.id}
                data-row-id={admin.id}
                className="rounded-md transition-shadow"
              >
                <ResourceRow
                  Icon={ShieldCheck}
                  primary={admin.name ?? admin.email}
                  secondary={admin.email}
                  // A role is not a health state: the neutral tone for
                  // both (status colours are never decorative).
                  status={{
                    kind: "unknown",
                    label: resolveMemberRoleLabel(admin.role, locale),
                  }}
                  onSelect={() => onOpenMember(fullMember, true)}
                />
              </div>
            );
          })}
        </div>
      )}
      <ChangeOwnerModal
        isOpen={changeOwner.isOpen}
        onClose={changeOwner.onClose}
      />
    </SectionCard>
  );
}
