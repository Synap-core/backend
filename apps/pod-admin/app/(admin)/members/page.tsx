"use client";

/**
 * Members — the people on this pod. Agents have their own page (`/agents`).
 *
 * First, while somebody waits for it: an owner's answer for the people who
 * joined before roles existed (`roles-to-answer-section.tsx`). Then two
 * SectionCards:
 *   1. People           — every human across every space, grouped by pod role
 *                         (by space role under a chosen space). A row opens
 *                         the person's page (`/members/[id]`). The owner's
 *                         "Change the owner" sits here.
 *   2. Pending invites  — sent, not yet accepted (hidden when empty).
 *
 * `?focus=<userId>` is received by the `data-row-id` wrappers. `?space=<id>`
 * (a space's People door) narrows the list to that space's people.
 */

import { Button, useDisclosure } from "@heroui/react";
import { Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import { useFocusRow } from "../components/use-focus-row";
import { FilterChip } from "../components/filter-chip";
import { spaceOf } from "../components/access-grid/who-can-model";
import { AddPeopleModal } from "./_lib/add-people-modal";
import { memberSpaces, membersOfSpace } from "./_lib/helpers";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./_lib/copy";
import { MembersByRoleSection } from "./_lib/members-by-role-section";
import { PendingInvitesSection } from "./_lib/pending-invites-section";
import { RolesToAnswerSection } from "./_lib/roles-to-answer-section";
import { ChangeOwnerModal, PendingOwnerChange } from "./_lib/owner-change";
import { usePodRoles } from "./_lib/use-pod-roles";
import { personHref } from "../../../lib/console-nav";
import { ResourceRowError } from "../components/resource-row";
import { useConsoleRole } from "../components/side-nav-role";

const CATALOGS = { en, fr };

export default function MembersPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <MembersInner />
    </Suspense>
  );
}

function MembersInner() {
  const inviteDisclosure = useDisclosure();

  const podMembersQuery = trpc.workspaces.listPodMembers.useQuery(undefined, {
    staleTime: 60_000,
  });

  useEffect(() => {
    if (podMembersQuery.isError) {
      redirectToLoginIfUnauthorized(podMembersQuery.error);
    }
  }, [podMembersQuery.isError, podMembersQuery.error]);
  const isAuthRedirecting =
    podMembersQuery.error?.data?.code === "UNAUTHORIZED";

  useFocusRow({ ready: !podMembersQuery.isLoading });

  const locale = useConsoleLocale();
  const people = podMembersQuery.data ?? [];
  const spaces = memberSpaces(people);
  const asked = useSearchParams().get("space");
  // Until the people are read the address is taken as asked.
  const space = podMembersQuery.data ? spaceOf(asked, spaces) : asked;

  const t = useT(CATALOGS);
  // A member reads the people of their own spaces (`listPodMembers` is
  // floored on them), nothing more (Lane M): pod roles, pending invites, Add
  // people and a person's page are a pod admin's.
  const isAdmin = useConsoleRole() === "admin";
  const router = useRouter();
  const roles = usePodRoles();
  const changeOwner = useDisclosure();
  const podView = isAdmin && !space;

  return (
    <PageShell>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          isAdmin ? (
            <Button
              color="primary"
              variant="solid"
              radius="md"
              size="md"
              startContent={<Plus className="h-4 w-4" />}
              onPress={inviteDisclosure.onOpen}
            >
              {t("add")}
            </Button>
          ) : undefined
        }
      />

      {spaces.length > 0 ? (
        <div className="mb-4">
          <FilterChip
            label={resolveObjectNoun("workspace", locale)}
            param="space"
            value={space}
            options={spaces.map((s) => ({ id: s.id, label: s.name }))}
          />
        </div>
      ) : null}

      <div className="flex flex-col gap-4">
        {podView && roles.isError ? (
          <ResourceRowError
            message={t("list.rolesFailed")}
            onRetry={roles.retry}
          />
        ) : null}
        <RolesToAnswerSection />
        <MembersByRoleSection
          members={membersOfSpace(people, space)}
          bySpace={Boolean(space)}
          podRoleOf={podView && roles.ready ? roles.roleOf : undefined}
          isLoading={podMembersQuery.isLoading || isAuthRedirecting}
          isError={podMembersQuery.isError}
          onRetry={() => void podMembersQuery.refetch()}
          onOpenMember={
            isAdmin ? (m) => router.push(personHref(m.id)) : undefined
          }
          actions={
            podView && roles.viewerIsOwner && !roles.pendingOwnerChange ? (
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
          lead={
            podView && roles.viewerIsOwner && roles.pendingOwnerChange ? (
              <PendingOwnerChange pending={roles.pendingOwnerChange} />
            ) : null
          }
        />
        {isAdmin && <PendingInvitesSection />}
      </div>

      {isAdmin && (
        <>
          <ChangeOwnerModal
            isOpen={changeOwner.isOpen}
            onClose={changeOwner.onClose}
          />

          <AddPeopleModal
            key={space ?? "pod"}
            spaceId={space}
            isOpen={inviteDisclosure.isOpen}
            onClose={inviteDisclosure.onClose}
          />
        </>
      )}
    </PageShell>
  );
}
