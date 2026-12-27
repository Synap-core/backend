"use client";

/**
 * A role in a space (Admin, Editor, Viewer): what it may do, set by the pod's
 * and the spaces' owners and admins (founder, 26 Dec 2026: every permission has
 * a default an admin or owner can change). One column, the Object template:
 *
 *   header   "<Role>, in a space"; its line says AIs have their own roles,
 *            with the door; ⋯ holds History of changes
 *   Where    one chip: Every space (the pod's answer), or one space where the
 *            reader is an owner or admin (its own answer)
 *   rows     one per act a check reads (`ANSWERED_ROLE_ACTS`; an answer
 *            nothing reads is not drawn): the answer as a switch, the default
 *            marked, who changed it and "Back to default" beside a change;
 *            the row's ⋯ locks it for every space
 *
 * Every space: a pick first shows where it holds and which spaces keep their
 * own answer (`placeAnswers.preview`), then saves. A space: saves at once; an
 * option looser than the pod's lock cannot be picked. Somebody who may not
 * change the place reads the answer as a mark. The pod decides who may
 * (`changePlaceAnswer`); a refusal is said in its words.
 */

import {
  addToast,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
} from "@heroui/react";
import { Lock, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import {
  resolveAnswers,
  type AnsweredRoleAct,
  type QuestionName,
  type SpaceAnsweringRole,
} from "@synap-core/types/place-answers";
import {
  resolveActionLabel,
  resolveMemberRoleLabel,
} from "@synap-core/types/vocabulary";
import { navHref } from "../../../../lib/console-nav";
import { formatDate, readableError } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { SegmentedLevelControl } from "../../../_lib/access/level-control";
import { ConfirmModal } from "../../components/confirm-modal";
import { FilterChip } from "../../components/list-page";
import {
  PageHeader,
  PageShell,
  PageSkeleton,
} from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { SectionTitle } from "../../components/section-title";
import {
  VerdictMark,
  verdictWords,
  type VerdictMode,
} from "../../components/verdict-mark";
import { PERMISSIONS_CATALOGS } from "./copy";

/** The role pages of people's roles in a space: `/permissions/roles/<id>`. */
export const PEOPLE_ROLE_IDS: Readonly<Record<string, SpaceAnsweringRole>> = {
  "space-admin": "space:admin",
  "space-editor": "space:editor",
  "space-viewer": "space:viewer",
};

/** The page id of a person's role in a space; null for the owner (never limited). */
export function peopleRoleId(memberRole: string): string | null {
  const id = `space-${memberRole}`;
  return id in PEOPLE_ROLE_IDS ? id : null;
}

const WHERE_PARAM = "where";

/** An answer is drawn as the run mode it is. */
const MODE: Record<string, VerdictMode> = {
  goes_ahead: "auto",
  asks_first: "ask",
  never: "never",
};

type ForRole = inferRouterOutputs<AppRouter>["placeAnswers"]["forRole"];
type Act = ForRole["acts"][number];
type Said = Act["pod"];

export function PeopleRolePage({ role }: { role: SpaceAnsweringRole }) {
  const t = useT(PERMISSIONS_CATALOGS);
  const locale = useConsoleLocale();
  const where = useSearchParams().get(WHERE_PARAM);
  const read = trpc.placeAnswers.forRole.useQuery({ role });
  const [history, setHistory] = useState(false);
  const roleName = resolveMemberRoleLabel(role.slice("space:".length), locale);

  if (read.isLoading)
    return (
      <PageShell>
        <PageSkeleton rows={3} />
      </PageShell>
    );
  if (read.isError || !read.data)
    return (
      <PageShell>
        <PageHeader title={t("people.title", { role: roleName })} />
        <ResourceRowError
          message={t("people.failed")}
          onRetry={() => void read.refetch()}
        />
      </PageShell>
    );

  const data = read.data;
  // A space the reader does not manage is not a place they can choose here.
  const space = data.spaces.find((s) => s.id === where) ?? null;
  return (
    <PageShell>
      <PageHeader
        title={t("people.title", { role: roleName })}
        description={
          <>
            {t("people.line")}{" "}
            <Link
              href={`${navHref("permRoles")}?for=agents`}
              className="underline underline-offset-2"
            >
              {t("people.aiDoor")}
            </Link>
          </>
        }
        actions={
          <Dropdown>
            <DropdownTrigger>
              <Button isIconOnly variant="light" aria-label={t("people.more")}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              aria-label={t("people.more")}
              onAction={() => setHistory(true)}
            >
              <DropdownItem key="history">{t("people.history")}</DropdownItem>
            </DropdownMenu>
          </Dropdown>
        }
      />
      {data.spaces.length > 0 ? (
        <div className="mb-4">
          <FilterChip
            label={t("people.where")}
            allLabel={t("people.everySpace")}
            param={WHERE_PARAM}
            value={space?.id ?? null}
            showCount={false}
            options={data.spaces.map((s) => ({ id: s.id, label: s.name }))}
          />
        </div>
      ) : null}
      <SectionTitle title={t("people.records")} />
      <ul className="divide-y divide-[var(--synap-border-color)]">
        {data.acts.map((act) => (
          <ActRow
            key={act.act}
            role={role}
            act={act}
            data={data}
            space={space}
            onChanged={() => void read.refetch()}
          />
        ))}
      </ul>
      {history ? (
        <HistorySheet
          role={role}
          acts={data.acts.map((a) => a.act)}
          spaceNames={new Map(data.spaces.map((s) => [s.id, s.name]))}
          onClose={() => setHistory(false)}
        />
      ) : null}
    </PageShell>
  );
}

function ActRow({
  role,
  act,
  data,
  space,
  onChanged,
}: {
  role: SpaceAnsweringRole;
  act: Act;
  data: ForRole;
  space: ForRole["spaces"][number] | null;
  onChanged: () => void;
}) {
  const t = useT(PERMISSIONS_CATALOGS);
  const locale = useConsoleLocale();
  const [pending, setPending] = useState<string | null>(null);
  const change = trpc.placeAnswers.change.useMutation({
    onSuccess: () => {
      setPending(null);
      onChanged();
    },
    onError: (err) => {
      setPending(null);
      addToast({
        title: t("people.changeFailed"),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });
  const question = act.question as QuestionName;
  const pod = act.pod;
  const own = space
    ? (act.spaces.find((s) => s.id === space.id)?.own ?? null)
    : null;
  const podLocked = Boolean(pod?.lockedBy);
  // What holds here, by the one rule (`resolveAnswers`).
  const holds =
    resolveAnswers([
      {
        question,
        pod: pod && { answer: pod.answer, locked: podLocked },
        space: own && { answer: own.answer, locked: false },
      },
    ])?.answer ?? null;
  const mayChange = space ? space.mayChange : data.pod.mayChange;
  // From the loosest to the strictest, as the switch reads.
  const shown = [...act.answers].reverse();
  const words = Object.fromEntries(
    shown.map((a) => [a, verdictWords(MODE[a] ?? "mixed", locale)])
  ) as Record<string, string>;
  // A space may be stricter than the pod's lock, never looser.
  const looser =
    space && podLocked && pod
      ? act.answers.filter(
          (a) =>
            act.answers.indexOf(a) >
            Math.max(act.answers.indexOf(pod.answer), 0)
        )
      : [];
  const save = (answer: string | null, locked?: boolean) =>
    change.mutate({
      question,
      workspaceId: space?.id ?? null,
      answer,
      ...(locked === undefined ? {} : { locked }),
    });
  const pick = (answer: string) => {
    if (answer === holds) return;
    if (space) save(answer);
    else setPending(answer);
  };
  const lockMenu =
    !space &&
    data.pod.mayLock &&
    (!podLocked || pod?.lockedBy !== "owner" || data.pod.isOwner);
  const actionWord = resolveActionLabel(act.act, "imperative", locale);

  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-sm font-medium">{actionWord}</span>
        {podLocked && !space ? (
          <span className="inline-flex items-center gap-1 text-xs text-foreground/65">
            <Lock className="h-3.5 w-3.5" aria-hidden />
            {t("people.locked")}
          </span>
        ) : null}
        {mayChange && holds ? (
          <SegmentedLevelControl
            label={actionWord}
            levels={shown}
            level={holds}
            words={words}
            quiet="never"
            disabled={looser}
            isDisabled={change.isPending}
            onChange={pick}
          />
        ) : holds ? (
          <VerdictMark mode={MODE[holds] ?? "mixed"} />
        ) : null}
        {lockMenu ? (
          <Dropdown>
            <DropdownTrigger>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                aria-label={t("people.more")}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              aria-label={t("people.more")}
              onAction={() =>
                podLocked ? save(pod!.answer, false) : save(holds, true)
              }
            >
              <DropdownItem key="lock">
                {podLocked ? t("people.unlock") : t("people.lock")}
              </DropdownItem>
            </DropdownMenu>
          </Dropdown>
        ) : null}
      </div>
      <RowNote
        said={space ? own : pod}
        space={space}
        podAnswer={pod?.answer ?? act.default}
        podLock={space && podLocked ? pod : null}
        words={words}
        mayChange={mayChange}
        onBack={() => save(null)}
      />
      {pending ? (
        <ConfirmChange
          question={question}
          action={actionWord}
          answer={words[pending]!}
          words={words}
          role={role}
          isPending={change.isPending}
          onClose={() => setPending(null)}
          onConfirm={() => save(pending)}
        />
      ) : null}
    </li>
  );
}

/** The line under a row: the default, who changed it, or the space's own. */
function RowNote({
  said,
  space,
  podAnswer,
  podLock,
  words,
  mayChange,
  onBack,
}: {
  said: Said;
  space: { name: string } | null;
  podAnswer: string | null;
  podLock: Said;
  words: Record<string, string>;
  mayChange: boolean;
  onBack: () => void;
}) {
  const t = useT(PERMISSIONS_CATALOGS);
  const parts: React.ReactNode[] = [];
  if (!said)
    parts.push(
      space
        ? t("people.asEvery", { answer: podAnswer ? words[podAnswer] : "" })
        : t("people.default")
    );
  else {
    if (space) parts.push(t("people.ownAnswer"));
    const date = formatDate(said.changedAt);
    parts.push(
      said.changedBy
        ? t("people.changedBy", { name: said.changedBy, date })
        : t("people.changedOn", { date })
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2 text-xs text-foreground/65">
      {parts.map((p, i) => (
        <span key={i}>{p}</span>
      ))}
      {said && mayChange ? (
        <button
          type="button"
          className="underline underline-offset-2 hover:text-foreground"
          onClick={onBack}
        >
          {space ? t("people.backToEvery") : t("people.backToDefault")}
        </button>
      ) : null}
      {podLock ? (
        <span>
          {podLock.changedBy
            ? t("people.lockedBy", { name: podLock.changedBy })
            : t("people.lockedNoName")}
        </span>
      ) : null}
    </div>
  );
}

/** Before the pod's answer changes: where it holds, and who keeps their own. */
function ConfirmChange({
  question,
  action,
  answer,
  words,
  isPending,
  onClose,
  onConfirm,
}: {
  question: QuestionName;
  action: string;
  answer: string;
  words: Record<string, string>;
  role: SpaceAnsweringRole;
  isPending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useT(PERMISSIONS_CATALOGS);
  const preview = trpc.placeAnswers.preview.useQuery({ question });
  const p = preview.data;
  return (
    <ConfirmModal
      isOpen
      onClose={onClose}
      onConfirm={onConfirm}
      title={t("people.confirm.title", { action, answer })}
      confirmLabel={t("people.confirm.change")}
      confirmColor="primary"
      isPending={isPending}
      isConfirmDisabled={!p}
      consequence={
        preview.isError ? (
          <ResourceRowError
            message={t("people.confirm.failed")}
            onRetry={() => void preview.refetch()}
          />
        ) : !p ? (
          <PageSkeleton rows={2} />
        ) : (
          <div className="flex flex-col gap-1.5 text-sm">
            <p>
              {p.holdsIn.length > 0
                ? t("people.confirm.holds", {
                    names: p.holdsIn.map((s) => s.name).join(", "),
                  })
                : t("people.confirm.holdsNone")}
            </p>
            {p.notOpened > 0 ? (
              <p>{t("people.confirm.notOpened", { n: p.notOpened })}</p>
            ) : null}
            {p.keepsOwn.map((s) => (
              <p key={s.id}>
                {t("people.confirm.keeps", {
                  name: s.name,
                  answer: words[s.answer] ?? s.answer,
                })}
              </p>
            ))}
          </div>
        )
      }
    />
  );
}

/** Every change of this role's answers, newest first. */
function HistorySheet({
  role,
  acts,
  spaceNames,
  onClose,
}: {
  role: SpaceAnsweringRole;
  acts: readonly AnsweredRoleAct[];
  spaceNames: Map<string, string>;
  onClose: () => void;
}) {
  const t = useT(PERMISSIONS_CATALOGS);
  const locale = useConsoleLocale();
  // One act today; each act's history is its own read when there are more.
  const act = acts[0]!;
  const read = trpc.placeAnswers.history.useQuery({ role, act });
  const word = (a: string | null) =>
    a ? verdictWords(MODE[a] ?? "mixed", locale) : t("people.history.default");
  return (
    <Modal isOpen onClose={onClose} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader>{t("people.history")}</ModalHeader>
        <ModalBody className="pb-6">
          {read.isLoading ? (
            <PageSkeleton rows={3} />
          ) : read.isError ? (
            <ResourceRowError
              message={t("people.history.failed")}
              onRetry={() => void read.refetch()}
            />
          ) : (read.data ?? []).length === 0 ? (
            <p className="text-sm text-foreground/65">
              {t("people.history.empty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {read.data!.map((r) => {
                const place = r.space
                  ? (r.space.name ?? spaceNames.get(r.space.id) ?? "")
                  : t("people.history.everySpace");
                const line =
                  r.answerBefore === r.answerAfter
                    ? r.lockedAfter
                      ? t("people.history.lockedRow", {
                          place,
                          after: word(r.answerAfter),
                        })
                      : t("people.history.unlockedRow", { place })
                    : t("people.history.row", {
                        place,
                        before: word(r.answerBefore),
                        after: word(r.answerAfter),
                      });
                const date = formatDate(r.changedAt);
                return (
                  <li key={r.id} className="flex flex-col">
                    <span>{line}</span>
                    <span className="text-xs text-foreground/65">
                      {r.changedBy
                        ? t("people.history.by", { name: r.changedBy, date })
                        : t("people.changedOn", { date })}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
