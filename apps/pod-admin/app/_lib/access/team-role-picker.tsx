"use client";

/**
 * A person's ROLE PICKER at a place (team roles, 29 Dec 2026; design: pod
 * document 0c7c93e2): one choice of the pod, a space or a project. It reads
 * "as their seat" until another role is picked (the system row of the seat's
 * own role); picking one gives it on the seat (`grantRoles.give`; a default
 * row in a space goes through the seat's own door, `updateMemberRole`, which
 * keeps its wait for approval).
 *
 * Nobody gives a role wider than their own: the pod refuses it in words. The
 * refusal is said under the picker with a door to the role, so the reader
 * sees what it allows; the picker goes back to what the seat holds. A failed
 * read of the roles is said, never drawn as an empty list.
 *
 * Where the pod cannot say which role a seat holds (the pod seat and a
 * project seat have no read yet), the picker is a GIVE: it shows "Give a
 * role" with no choice marked.
 */

import { addToast, Select, SelectItem } from "@heroui/react";
import { roleAnswer } from "@synap-core/types/grants";
import Link from "next/link";
import { useMemo, useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { readableError } from "../../../lib/format";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { pickerOptions, type PickerRole } from "./team-role-options";
import { podRoleName, roleHref } from "./roles";
import { ROLES_CATALOGS } from "./roles-copy";

/** The pod's reason code for a role wider than the giver's own (`services/team-roles.ts`). */
export const ROLE_WIDER_THAN_GIVER = "ROLE_WIDER_THAN_GIVER";

/** A typed refusal's machine code: tRPC carries it as `data.reasonCode`. */
function reasonCodeOf(e: unknown): unknown {
  return (e as { data?: { reasonCode?: unknown } | null } | null)?.data
    ?.reasonCode;
}

export type SeatPlace =
  | { kind: "pod" }
  | { kind: "space"; workspaceId: string }
  | { kind: "project"; projectId: string };

/** Space roles the seat's own door changes (it keeps the wait for approval). */
const SEAT_DOOR_ROLES = ["admin", "editor", "viewer"] as const;
type SeatDoorRole = (typeof SEAT_DOOR_ROLES)[number];

export function TeamRolePicker({
  userId,
  at,
  placeName,
  seatRole,
  teamRoleId,
  known = true,
  isDisabled = false,
  onGiven,
}: {
  userId: string;
  at: SeatPlace;
  /** The place in words, for the accessible name ("Brand", "the pod"). */
  placeName: string;
  /** The seat's role as the pod names it; null when unread. */
  seatRole: string | null;
  /** The team role the seat points to; null = its role's default row. */
  teamRoleId: string | null;
  /** False where the pod cannot say what the seat holds: the picker gives. */
  known?: boolean;
  isDisabled?: boolean;
  onGiven?: () => void;
}) {
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const roles = trpc.grantRoles.list.useQuery(undefined, {
    staleTime: 30_000,
  });
  const [refused, setRefused] = useState<string | null>(null);

  const options = useMemo(
    () =>
      pickerOptions(
        (roles.data ?? []) as readonly (PickerRole & { id: string })[],
        at.kind,
        seatRole,
        teamRoleId !== null
      ),
    [roles.data, at.kind, seatRole, teamRoleId]
  );
  const asSeat = options.find((o) => o.asSeat)?.role ?? null;
  const selected = known ? (teamRoleId ?? asSeat?.id ?? null) : null;
  // A role on a project only limits further: said where it is given.
  const held = (roles.data ?? []).find((r) => r.id === selected);
  const viewsOnProject =
    at.kind === "project" &&
    teamRoleId !== null &&
    !!held?.base &&
    roleAnswer(
      { base: held.base, acts: held.acts ?? {}, systemKey: held.systemKey },
      "message.post"
    ) === "never";
  const nameOf = (o: (typeof options)[number]) =>
    o.asSeat
      ? tr("pick.asSeat", { role: podRoleName(tr, o.role.systemKey!, locale) })
      : o.role.systemKey
        ? podRoleName(tr, o.role.systemKey, locale)
        : o.role.name;

  const done = (proposed: boolean) => {
    void utils.grantRoles.invalidate();
    void utils.workspaces.listPodMembers.invalidate();
    void utils.workspaces.listMembers.invalidate();
    void utils.access.invalidate();
    addToast({
      title: proposed ? tr("pick.proposed") : tr("pick.saved"),
      color: "default",
    });
    onGiven?.();
  };
  const failed = (
    roleId: string,
    e: { message?: string; data?: { code?: string | null } | null }
  ) => {
    if (redirectToLoginIfUnauthorized(e)) return;
    // The pod's refusal of a wider role, by its reason code (never its
    // English sentence): said with a door to the role.
    if (reasonCodeOf(e) === ROLE_WIDER_THAN_GIVER) {
      setRefused(roleId);
      return;
    }
    addToast({
      title: tr("pick.failed"),
      description: readableError(e.message),
      color: "danger",
    });
  };
  const give = trpc.grantRoles.give.useMutation({
    onSuccess: () => done(false),
    onError: (e, v) => failed(v.roleId, e),
  });
  const seatDoor = trpc.workspaces.updateMemberRole.useMutation({
    onSuccess: (res) => done(res.status === "proposed"),
    onError: (e, v) => failed(rowIdOfSeatRole(v.role), e),
  });
  const rowIdOfSeatRole = (role: string) =>
    options.find((o) => o.role.systemKey === role)?.role.id ?? "";

  const pick = (id: string) => {
    const option = options.find((o) => o.role.id === id);
    if (!option || (known && id === selected)) return;
    setRefused(null);
    const key = option.role.systemKey;
    if (
      at.kind === "space" &&
      key &&
      (SEAT_DOOR_ROLES as readonly string[]).includes(key)
    )
      seatDoor.mutate({
        workspaceId: at.workspaceId,
        userId,
        role: key as SeatDoorRole,
      });
    else give.mutate({ roleId: id, userId, at });
  };

  if (roles.isError)
    return (
      <ResourceRowError
        message={tr("pick.listFailed")}
        onRetry={() => void roles.refetch()}
      />
    );
  const pending = give.isPending || seatDoor.isPending;
  return (
    <div className="flex flex-col gap-1">
      <Select
        size="sm"
        radius="md"
        className="w-44"
        aria-label={tr("pick.aria", { place: placeName })}
        placeholder={tr("pick.placeholder")}
        selectedKeys={selected ? [selected] : []}
        disallowEmptySelection={known}
        isDisabled={isDisabled || pending || roles.isLoading}
        onSelectionChange={(keys) => {
          const next = [...keys][0];
          if (typeof next === "string") pick(next);
        }}
      >
        {options.map((o) => (
          <SelectItem key={o.role.id}>{nameOf(o)}</SelectItem>
        ))}
      </Select>
      {viewsOnProject ? (
        <p className="type-meta text-foreground/70">
          {tr("pick.viewsOnProject")}
        </p>
      ) : null}
      {refused ? (
        <p role="alert" className="type-meta text-foreground/70">
          {tr("pick.wider")}{" "}
          <Link
            href={roleHref(refused)}
            className="text-foreground underline underline-offset-2"
          >
            {tr("pick.wider.door")}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
