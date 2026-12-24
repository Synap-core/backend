"use client";

/**
 * "Move to another project", behind a goal's ⋯. This sheet renders ONE goal so
 * the person can put it in another project: they choose the project, read what
 * goes, stays and changes, and press the one filled button. The dialog, its
 * search, rows and panes are the shared picker (`../../picker`); on a phone
 * the list and the preview take turns.
 *
 * Only what they read is written: when it changed meanwhile the pod refuses,
 * and the sheet shows what would move now.
 */

import { addToast, Button } from "@heroui/react";
import { keepPreviousData } from "@tanstack/react-query";
import { FolderKanban } from "lucide-react";
import { useRef, useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { personError } from "../../person-error";
import {
  PickerBody,
  PickerFooter,
  PickerHeader,
  PickerHint,
  PickerList,
  PickerModal,
  PickerPanes,
  PickerPreview,
  PickerRow,
  PickerSearch,
  useDebounced,
  usePickerSteps,
} from "../../picker/picker";
import { showsSearch } from "../../picker/model";
import { GOAL_MOVE_CATALOGS } from "./copy";
import { goalMoveGroups } from "./goal-move-model";
import { MoveLines } from "./move-lines";

/** Rows of one read: more are found by their name. */
const PROJECTS_LIMIT = 50;
/** Fewer projects than this need no search. */
const SEARCH_MIN = 6;

/** The pod's refusal of a move that is no longer the one that was read. */
const isChanged = (err: unknown) =>
  (err as { data?: { code?: string } } | null)?.data?.code === "CONFLICT";

export interface MovingGoal {
  id: string;
  name: string;
  projectId: string;
}

export function GoalMoveSheet(props: {
  goal: MovingGoal;
  open: boolean;
  onClose: () => void;
  onMoved: (to: { id: string; name: string }) => void;
}) {
  const t = useT(GOAL_MOVE_CATALOGS);
  // Not closed while the move runs: the page could not say how it ended.
  const [moving, setMoving] = useState(false);
  return (
    <PickerModal
      isOpen={props.open}
      onClose={() => !moving && props.onClose()}
      closeLabel={t("move.close")}
    >
      <GoalMoveBody {...props} moving={moving} setMoving={setMoving} />
    </PickerModal>
  );
}

function GoalMoveBody({
  goal,
  onClose,
  onMoved,
  moving,
  setMoving,
}: {
  goal: MovingGoal;
  onClose: () => void;
  onMoved: (to: { id: string; name: string }) => void;
  moving: boolean;
  setMoving: (on: boolean) => void;
}) {
  const t = useT(GOAL_MOVE_CATALOGS);
  const [to, setTo] = useState<{ id: string; name: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const search = useDebounced(query, 250).trim();
  // The search is the pod's: it reaches every project, not the rows loaded.
  const projects = trpc.projects.list.useQuery(
    {
      limit: PROJECTS_LIMIT,
      status: "active",
      editable: true,
      ...(search ? { search } : {}),
    },
    // The rows stay while a search is on its way.
    { staleTime: 60_000, retry: false, placeholderData: keepPreviousData }
  );
  const preview = trpc.tracks.movePreview.useQuery(
    { id: goal.id, toProjectId: to?.id ?? "" },
    { enabled: to !== null, retry: false, staleTime: 0, gcTime: 0 }
  );
  const move = trpc.tracks.move.useMutation();
  const steps = usePickerSteps(to?.id ?? null);
  const rows = (projects.data?.items ?? []).filter(
    (p) => p.id !== goal.projectId
  );
  const more = projects.data?.pagination.hasMore === true;
  // Once a list is long enough to search, a search that finds little keeps it.
  const searchable = useRef(false);
  searchable.current ||= showsSearch({
    search: query,
    total: more ? PROJECTS_LIMIT : rows.length,
    min: SEARCH_MIN,
  });
  const read = to ? preview.data : undefined;

  const moveNow = async () => {
    if (!read || moving) return;
    setNote(null);
    setMoving(true);
    try {
      const done = await move.mutateAsync({
        id: goal.id,
        toProjectId: read.to.id,
        fingerprint: read.fingerprint,
      });
      setMoving(false);
      onClose();
      if (done.status === "proposed")
        addToast({ title: t("move.proposed"), color: "default" });
      else onMoved(read.to);
    } catch (err) {
      if (isChanged(err)) {
        await preview.refetch();
        setNote(t("move.changed"));
      } else setNote(personError(err, t("move.failed")));
      setMoving(false);
    }
  };

  const list = (
    <>
      {searchable.current && (
        <PickerSearch
          label={t("move.to.search")}
          value={query}
          onValueChange={setQuery}
        />
      )}
      {projects.isError ? (
        <ResourceRowError
          compact
          message={t("move.to.failed")}
          onRetry={() => void projects.refetch()}
        />
      ) : projects.isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : rows.length === 0 ? (
        <p className="px-2 type-meta text-foreground/65">
          {search ? t("move.to.noMatch", { query: search }) : t("move.to.none")}
        </p>
      ) : (
        <PickerList label={t("move.to")}>
          {rows.map((p) => (
            <PickerRow
              key={p.id}
              selected={to?.id === p.id}
              icon={<FolderKanban className="h-4 w-4" aria-hidden />}
              name={p.name}
              meta={
                p.parent
                  ? t("move.to.inside", { project: p.parent.name })
                  : (p.description ?? "")
              }
              onPress={() => {
                setTo({ id: p.id, name: p.name });
                setNote(null);
                steps.toPreview();
              }}
              rowRef={steps.rowRef(p.id)}
            />
          ))}
        </PickerList>
      )}
      {more && !projects.isError && (
        <p className="px-2 pt-1 type-meta text-foreground/65">
          {t("move.to.more", { n: rows.length })}
        </p>
      )}
    </>
  );

  return (
    <>
      <PickerHeader>{t("move.title", { name: goal.name })}</PickerHeader>
      <PickerBody>
        <PickerPanes
          steps={steps}
          list={list}
          backLabel={t("move.to.back")}
          preview={
            !to ? (
              <PickerHint>{t("move.hint")}</PickerHint>
            ) : (
              <PickerPreview name={to.name} meta={t("move.body")}>
                {/* Read out when it lands, and again when it changed. */}
                <div
                  role="status"
                  aria-busy={preview.isFetching}
                  className="flex flex-col gap-3 overflow-y-auto"
                >
                  {note && <p className="type-meta text-status-down">{note}</p>}
                  {preview.isError ? (
                    <ResourceRowError
                      compact
                      message={personError(preview.error, t("move.readFailed"))}
                      onRetry={() => void preview.refetch()}
                    />
                  ) : read ? (
                    <MoveLines groups={goalMoveGroups(read, t)} />
                  ) : (
                    <>
                      <span className="sr-only">{t("move.reading")}</span>
                      <ResourceRowSkeleton count={2} />
                    </>
                  )}
                </div>
              </PickerPreview>
            )
          }
        />
      </PickerBody>
      <PickerFooter
        steps={steps}
        why={null}
        cancelLabel={t("move.cancel")}
        onCancel={() => !moving && onClose()}
        act={
          to && (
            <Button
              color="primary"
              isLoading={moving}
              isDisabled={
                !read || preview.isFetching || read.blockers.length > 0
              }
              onPress={() => void moveNow()}
            >
              {t("move.confirm")}
            </Button>
          )
        }
      />
    </>
  );
}
