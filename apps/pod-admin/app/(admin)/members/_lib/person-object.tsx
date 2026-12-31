"use client";

/**
 * One person's page: who they are (name, pod role), then Spaces (their seat
 * in each, changed here), May do (what they can do, read; their pod role
 * changes here) and Activity. The admin acts (reset password, revoke keys,
 * remove from the pod) are the ⋯ menu, a pod admin's alone.
 *
 * A person is read from the reader's own spaces (`listPodMembers`) and, for
 * one who shares none, from the pod's holder read (`access.list`).
 */

import { Avatar } from "@heroui/react";
import { LockKeyhole } from "lucide-react";
import { useEffect } from "react";
import { personAccessHref } from "../../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { podRoleName } from "../../../_lib/access/roles";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { DoorChip } from "../../../_lib/object/door-chip";
import { loadFailure, notFound } from "../../../_lib/object/load-failure";
import type { ObjectFrame } from "../../../_lib/object/views/object-frame";
import { ResourceRowError } from "../../components/resource-row";
import { en, fr } from "./copy";
import { PersonActivity } from "./person-activity";
import { PersonMayDo } from "./person-may-do";
import { PersonMoreMenu } from "./person-more-menu";
import { PersonSpaces } from "./person-spaces";
import { usePodRoles } from "./use-pod-roles";

const CATALOGS = { en, fr };

export function PersonObject({
  id,
  frame,
  viewerIsPodAdmin,
  onRemoved,
}: {
  id: string;
  frame: ObjectFrame;
  viewerIsPodAdmin: boolean;
  onRemoved: () => void;
}) {
  const t = useT(CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const people = trpc.workspaces.listPodMembers.useQuery(undefined, {
    staleTime: 60_000,
  });
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const roles = usePodRoles();

  useEffect(() => {
    if (people.error) redirectToLoginIfUnauthorized(people.error);
  }, [people.error]);

  const failure = loadFailure(people.error, "Person");
  if (failure) return frame.failure({ kind: "person", id, failure });
  if (people.isLoading) return frame.loading(t("person.loading"));

  const member = people.data?.find((m) => m.id === id);
  const knownName = member ? null : roles.nameOf(id);
  if (!member && !knownName) {
    // The pod's holder read may still name them.
    if (viewerIsPodAdmin && !roles.ready && !roles.isError)
      return frame.loading(t("person.loading"));
    return frame.failure({ kind: "person", id, failure: notFound("Person") });
  }

  const name = member?.name ?? member?.email ?? knownName!;
  const email = member?.email ?? null;
  const spaces = member?.workspaces ?? [];
  const podRole = viewerIsPodAdmin ? roles.roleOf(id) : null;
  const isSelf = me.data?.id === id;
  const roleWord =
    podRole === "owner"
      ? t("person.ownerOfPod")
      : podRole
        ? podRoleName(tr, podRole, locale)
        : null;

  return frame.object({
    header: {
      kind: "person",
      mark: (
        <Avatar
          src={member?.avatarUrl ?? undefined}
          name={name}
          size="md"
          radius="full"
          classNames={{ base: "shrink-0" }}
        />
      ),
      title: name,
      summary: (
        <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
          {email && email !== name ? <span>{email}</span> : null}
          {roleWord ? (
            <DoorChip
              href={personAccessHref(id)}
              Icon={LockKeyhole}
              label={roleWord}
              ariaLabel={t("person.role.change.aria", { role: roleWord })}
              className="inline-flex"
            />
          ) : null}
        </span>
      ),
      breadcrumb: frame.breadcrumb?.(name),
      overflow: viewerIsPodAdmin ? (
        <PersonMoreMenu
          userId={id}
          name={name}
          email={email}
          isSelf={isSelf}
          onRemoved={onRemoved}
        />
      ) : undefined,
    },
    children:
      viewerIsPodAdmin && roles.isError ? (
        <ResourceRowError
          message={t("list.rolesFailed")}
          onRetry={roles.retry}
        />
      ) : undefined,
    tabs: [
      {
        key: "spaces",
        label: t("person.tab.spaces"),
        content: (
          <PersonSpaces
            userId={id}
            name={name}
            email={email}
            spaces={spaces}
            viewerIsPodAdmin={viewerIsPodAdmin}
          />
        ),
      },
      {
        key: "may",
        label: t("person.tab.may"),
        content: (
          <PersonMayDo
            userId={id}
            name={name}
            podRole={podRole}
            isSelf={isSelf}
            viewerIsOwner={viewerIsPodAdmin && roles.viewerIsOwner}
            viewerIsAdmin={viewerIsPodAdmin}
          />
        ),
      },
      {
        key: "activity",
        label: t("person.tab.activity"),
        content: viewerIsPodAdmin ? <PersonActivity userId={id} /> : null,
      },
    ],
  });
}
