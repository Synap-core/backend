"use client";

/**
 * A person's Spaces tab: their seat in each space, with its role. A pod
 * admin changes the role, removes the seat, or invites them to more spaces;
 * an owner's seat is shown and never changed here. Listed from the reader's
 * own spaces. The pod is the rule (`updateMemberRole`, `removeMember`): a
 * change may come back as a request waiting for approval.
 */

import { addToast, Button, Select, SelectItem } from "@heroui/react";
import { ArrowRight, Plus, UserMinus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { consolePath } from "@synap-core/types/console";
import { resolveMemberRoleLabel } from "@synap-core/types/vocabulary";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { formatRelative } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { personError } from "../../../_lib/person-error";
import { ConfirmModal } from "../../components/confirm-modal";
import { ResourceRow, ResourceRowEmpty } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { AddPeopleModal } from "./add-people-modal";
import { en, fr } from "./copy";
import type { PodMember } from "./helpers";

const CATALOGS = { en, fr };

/** Spaces listed before "Show all N". */
const SPACES_CAP = 8;

/** The roles a seat can be given here; owner is not one of them. */
const SEAT_ROLES = ["admin", "editor", "viewer"] as const;
type SeatRole = (typeof SEAT_ROLES)[number];

export function PersonSpaces({
  userId,
  name,
  email,
  spaces,
  viewerIsPodAdmin,
}: {
  userId: string;
  name: string;
  /** Absent when no shared space names them: they cannot be invited here. */
  email: string | null;
  spaces: PodMember["workspaces"];
  viewerIsPodAdmin: boolean;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const [leaving, setLeaving] = useState<
    PodMember["workspaces"][number] | null
  >(null);

  const refresh = () => {
    void utils.workspaces.listPodMembers.invalidate();
    void utils.access.list.invalidate();
    void utils.access.forHolder.invalidate();
  };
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
  const said = (res: { status: string }, done: string) =>
    addToast({
      title: res.status === "proposed" ? t("person.spaces.proposed") : done,
      color: "default",
    });

  const setRole = trpc.workspaces.updateMemberRole.useMutation({
    onSuccess: (res) => {
      refresh();
      said(res, t("person.spaces.saved"));
    },
    onError: (err) => failed(t("person.spaces.saveFailed"), err),
  });
  const leave = trpc.workspaces.removeMember.useMutation({
    onSuccess: (res) => {
      refresh();
      said(res, t("seat.removed"));
      setLeaving(null);
    },
    onError: (err) => {
      failed(t("seat.failed"), err);
      setLeaving(null);
    },
  });

  return (
    <SectionCard
      variant="flat"
      title={t("person.spaces.title")}
      count={spaces.length}
      actions={
        viewerIsPodAdmin && email ? (
          <Button
            size="sm"
            radius="md"
            variant="flat"
            startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
            onPress={() => setAdding(true)}
          >
            {t("person.spaces.add")}
          </Button>
        ) : undefined
      }
    >
      {spaces.length === 0 ? (
        <ResourceRowEmpty message={t("person.spaces.none")} />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {(all ? spaces : spaces.slice(0, SPACES_CAP)).map((space) => {
            const href = consolePath({ page: "space", id: space.id });
            const editable = viewerIsPodAdmin && space.role !== "owner";
            return (
              <ResourceRow
                key={space.id}
                wrap
                primary={space.name}
                secondary={formatRelative(space.joinedAt)}
                actions={
                  <div className="flex items-center gap-1">
                    {editable ? (
                      <Select
                        size="sm"
                        radius="md"
                        className="w-32"
                        aria-label={t("person.spaces.role", {
                          space: space.name,
                        })}
                        selectedKeys={[space.role]}
                        disallowEmptySelection
                        isDisabled={setRole.isPending}
                        onSelectionChange={(keys) => {
                          const next = [...keys][0] as SeatRole | undefined;
                          if (next && next !== space.role)
                            setRole.mutate({
                              workspaceId: space.id,
                              userId,
                              role: next,
                            });
                        }}
                      >
                        {SEAT_ROLES.map((role) => (
                          <SelectItem key={role}>
                            {resolveMemberRoleLabel(role, locale)}
                          </SelectItem>
                        ))}
                      </Select>
                    ) : (
                      <span className="type-meta text-foreground/65">
                        {resolveMemberRoleLabel(space.role, locale)}
                      </span>
                    )}
                    {href ? (
                      <Button
                        as={Link}
                        href={href}
                        isIconOnly
                        size="sm"
                        radius="full"
                        variant="light"
                        aria-label={t("person.spaces.open", {
                          space: space.name,
                        })}
                        className="h-10 w-10 min-w-10 text-foreground/65"
                      >
                        <ArrowRight aria-hidden className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                    {editable ? (
                      <Button
                        isIconOnly
                        size="sm"
                        radius="full"
                        variant="light"
                        aria-label={t("seat.remove", { space: space.name })}
                        className="h-10 w-10 min-w-10 text-foreground/65 hover:text-status-down"
                        onPress={() => setLeaving(space)}
                      >
                        <UserMinus aria-hidden className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </div>
                }
              />
            );
          })}
        </div>
      )}
      {spaces.length > SPACES_CAP ? (
        <Button
          size="sm"
          radius="md"
          variant="light"
          className="self-start"
          onPress={() => setAll((v) => !v)}
        >
          {all ? t("list.showFewer") : t("list.showAll", { n: spaces.length })}
        </Button>
      ) : null}

      {adding && email ? (
        <AddPeopleModal
          isOpen
          email={email}
          excludeSpaceIds={spaces.map((s) => s.id)}
          onClose={() => setAdding(false)}
        />
      ) : null}
      <ConfirmModal
        isOpen={Boolean(leaving)}
        onClose={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving) leave.mutate({ workspaceId: leaving.id, userId });
        }}
        title={t("seat.title", { space: leaving?.name ?? "" })}
        consequence={t("seat.consequence", { name })}
        confirmLabel={t("seat.confirm")}
        isPending={leave.isPending}
      />
    </SectionCard>
  );
}
