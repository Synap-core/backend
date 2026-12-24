"use client";

/**
 * "Move to another project", behind a goal's ⋯. This sheet renders ONE goal so
 * the person can put it in another project: they choose the project, read what
 * goes, stays and changes, and press the one filled button. Only what they
 * read is written: when it changed meanwhile the pod refuses, and the sheet
 * shows what would move now.
 */

import { addToast, Select, SelectItem } from "@heroui/react";
import { useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { personError } from "../../person-error";
import { GOAL_MOVE_CATALOGS } from "./copy";
import { goalMoveGroups } from "./goal-move-model";
import { MoveLines } from "./move-lines";

/** The pod's refusal of a move that is no longer the one that was read. */
const isChanged = (err: unknown) =>
  (err as { data?: { code?: string } } | null)?.data?.code === "CONFLICT";

export function GoalMoveSheet({
  goal,
  onClose,
  onMoved,
}: {
  goal: { id: string; name: string; projectId: string };
  onClose: () => void;
  onMoved: (to: { id: string; name: string }) => void;
}) {
  const t = useT(GOAL_MOVE_CATALOGS);
  const [to, setTo] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const projects = trpc.projects.list.useQuery(
    { limit: 200, status: "active", editable: true },
    { staleTime: 60_000 }
  );
  const preview = trpc.tracks.movePreview.useQuery(
    { id: goal.id, toProjectId: to ?? "" },
    { enabled: to !== null, retry: false, staleTime: 0, gcTime: 0 }
  );
  const move = trpc.tracks.move.useMutation();
  const options = (projects.data?.items ?? []).filter(
    (p) => p.id !== goal.projectId
  );
  const read = to ? preview.data : undefined;

  const moveNow = async () => {
    if (!read) return;
    setNote(null);
    try {
      const done = await move.mutateAsync({
        id: goal.id,
        toProjectId: read.to.id,
        fingerprint: read.fingerprint,
      });
      onClose();
      if (done.status === "proposed")
        addToast({ title: t("move.proposed"), color: "default" });
      else onMoved(read.to);
    } catch (err) {
      if (isChanged(err)) {
        await preview.refetch();
        setNote(t("move.changed"));
      } else setNote(personError(err, t("move.failed")));
    }
  };

  return (
    <ConfirmModal
      isOpen
      onClose={onClose}
      onConfirm={() => void moveNow()}
      title={t("move.title", { name: goal.name })}
      consequence={t("move.body")}
      confirmLabel={t("move.confirm")}
      cancelLabel={t("move.cancel")}
      confirmColor="primary"
      isPending={move.isPending}
      isConfirmDisabled={
        !read || preview.isFetching || read.blockers.length > 0
      }
    >
      <div className="flex flex-col gap-4">
        {projects.isError ? (
          <ResourceRowError
            compact
            message={t("move.to.failed")}
            onRetry={() => void projects.refetch()}
          />
        ) : projects.isSuccess && options.length === 0 ? (
          <p className="type-meta text-foreground/65">{t("move.to.none")}</p>
        ) : (
          <Select
            size="sm"
            radius="md"
            variant="bordered"
            label={t("move.to")}
            selectedKeys={to ? [to] : []}
            isLoading={projects.isLoading}
            isDisabled={move.isPending}
            onSelectionChange={(keys) => {
              setTo(Array.from(keys as Set<string>)[0] ?? null);
              setNote(null);
            }}
          >
            {options.map((p) => (
              <SelectItem key={p.id}>{p.name}</SelectItem>
            ))}
          </Select>
        )}
        {note && (
          <p role="status" className="type-meta text-status-down">
            {note}
          </p>
        )}
        {to === null ? null : preview.isError ? (
          <ResourceRowError
            compact
            message={personError(preview.error, t("move.readFailed"))}
            onRetry={() => void preview.refetch()}
          />
        ) : read ? (
          <MoveLines groups={goalMoveGroups(read, t)} />
        ) : (
          <div aria-label={t("move.reading")}>
            <ResourceRowSkeleton count={2} />
          </div>
        )}
      </div>
    </ConfirmModal>
  );
}
