"use client";

/**
 * Members — the people on this pod. Agents have their own page (`/agents`).
 *
 * Three independent SectionCards:
 *   1. Pod admins       — humans who own/admin the pod-admin workspace.
 *   2. Members by role  — every human across every workspace, deduped.
 *   3. Pending invites  — sent, not yet accepted (hidden when empty).
 *
 * `listPodMembers` is lifted to the page so the first two sections share the
 * same data and a single member drawer. `?focus=<userId>` (⌘K) is received
 * by the `data-row-id` wrappers in both lists. `?space=<id>` (a space's
 * People door) narrows the list to that space's people; the pod admins block,
 * which is not a space's, is then left out.
 */

import { Button, useDisclosure } from "@heroui/react";
import { Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import { useFocusRow } from "../components/use-focus-row";
import { FilterChip } from "../components/filter-chip";
import { spaceOf } from "../components/access-grid/who-can-model";
import { AddPeopleModal } from "./_lib/add-people-modal";
import { memberSpaces, membersOfSpace, type PodMember } from "./_lib/helpers";
import { MemberDrawer } from "./_lib/member-drawer";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./_lib/copy";
import { MembersByRoleSection } from "./_lib/members-by-role-section";
import { PendingInvitesSection } from "./_lib/pending-invites-section";
import { PodAdminsSection } from "./_lib/pod-admins-section";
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

  // Single shared drawer for every member row. The member is re-read from the
  // list, so a seat removed in the drawer leaves it.
  const [selected, setSelected] = useState<{
    id: string;
    isPodAdmin: boolean;
  } | null>(null);
  const drawerDisclosure = useDisclosure();

  const t = useT(CATALOGS);
  // A member reads the people of their own spaces (`listPodMembers` is
  // floored on them), nothing more (Lane M): the pod admins list, pending
  // invites, Add people and the member drawer are a pod admin's.
  const isAdmin = useConsoleRole() === "admin";

  function openMember(member: PodMember, isPodAdmin: boolean) {
    setSelected({ id: member.id, isPodAdmin });
    drawerDisclosure.onOpen();
  }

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
              size="sm"
              startContent={<Plus className="h-3.5 w-3.5" />}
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
        {isAdmin && !space && (
          <PodAdminsSection
            podMembers={podMembersQuery.data}
            onOpenMember={openMember}
          />
        )}
        <MembersByRoleSection
          members={membersOfSpace(people, space)}
          isLoading={podMembersQuery.isLoading || isAuthRedirecting}
          isError={podMembersQuery.isError}
          onRetry={() => void podMembersQuery.refetch()}
          onOpenMember={isAdmin ? (m) => openMember(m, false) : undefined}
        />
        {isAdmin && <PendingInvitesSection />}
      </div>

      {isAdmin && (
        <>
          <MemberDrawer
            member={people.find((m) => m.id === selected?.id) ?? null}
            isPodAdmin={selected?.isPodAdmin ?? false}
            isOpen={
              drawerDisclosure.isOpen &&
              people.some((m) => m.id === selected?.id)
            }
            onClose={drawerDisclosure.onClose}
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
