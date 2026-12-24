"use client";

/**
 * "Use it for…" (design f1979d03 §3, slice 1): the ONE sheet that places a
 * cell on a kind's part, from either end. A cell's page opens it with the
 * cell known (pick the kind); a kind's look opens it with the kind known
 * (pick the part, then the cell). It takes the inspector's place
 * (`ObjectConsole` `sheet`): one side only.
 *
 * One step at a time, a step not reached not drawn, as the design's
 * preview draws state b (proposal 4c07f5f5):
 *   1. where ("Places this cell fits"): each row "Deal · card", what is
 *      there now ("Now: Deal board v2, chosen by the pod") and a mark,
 *      Replaces or Adds, read from the look read (`profiles.kindLooks`); a
 *      place this cell already draws is not offered (it is in Used in);
 *   2. the place folds to a Back row; who sees it: just me, everyone in a
 *      space (named when there is one), the whole pod, nothing chosen for
 *      the person (a kind that lives in one space has only that space);
 *   3. confirm, opened under it: one callout (Replaces, for Sales), the new
 *      choice "(new)" first and the look it replaces struck through as a
 *      door, who keeps a nearer choice; the governance rule; ONE filled
 *      button.
 * The write is the look's one write (`useLookWrite`). Nothing is written
 * while what it replaces is unread or could not be read.
 *
 * `UseItForSheet` holds the reads and the answers; `UseItForBody` draws them.
 */
import {
  Button,
  Chip,
  Input,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
} from "@heroui/react";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useState, type ReactNode } from "react";
import { navHref } from "../../../../../lib/console-nav";
import { trpc } from "../../../../../lib/trpc";
import { ResourceRowError } from "../../../components/resource-row";
import { useKeptFilters } from "../console/use-console-query";
import { consoleItemHref } from "../display-tabs";
import { FOCUS_OUTLINE } from "../focus";
import { kindLooksT } from "./copy";
import {
  LOOK_PARTS,
  lookAnswersOf,
  partLookOf,
  type CellMetaLike,
  type ChosenBy,
  type KindLookRow,
  type LookScope,
  type PartLook,
} from "./kind-looks-model";
import { useKindLookRows } from "./use-kind-looks";
import {
  PLACES_SHOWN,
  cellChoices,
  initialAnswers,
  kindChoices,
  placeMark,
  scopeOutcome,
  spaceChoices,
  stepOf,
  writeOf,
  type PlaceMark,
  type SpaceLike,
  type UseItForAnswers,
  type UseItForEntry,
} from "./use-it-for-model";
import {
  useLookStates,
  useLookWrite,
  type LookWrite,
  type LookWriteState,
} from "./use-look-write";

type Words = ReturnType<typeof kindLooksT>;

/**
 * The sheet's title, for the console's header and drawer: a heading that
 * names the task and its object, with no ellipsis (the button that opens it
 * keeps its "…").
 */
export function useItForTitle(entry: UseItForEntry, t: Words): string {
  return entry.from === "cell"
    ? t("use.title.cell", { name: entry.cellName })
    : t("use.title.kind", { kind: entry.kind.name });
}

/** A read as the sheet needs it: its value, and whether it is read or failed. */
export interface SheetRead<T> {
  data: T;
  isLoading: boolean;
  isError: boolean;
  retry: () => void;
}

export function UseItForSheet({
  entry,
  readSlugs = [],
  onClose,
}: {
  entry: UseItForEntry;
  /** The kinds the cell reads: listed first. */
  readSlugs?: readonly string[];
  onClose: () => void;
}) {
  const t = kindLooksT();
  const [answers, setAnswers] = useState<UseItForAnswers>(() =>
    initialAnswers(entry)
  );
  const [needle, setNeedle] = useState("");
  const [showAll, setShowAll] = useState(false);
  const looks = useKindLookRows();
  const states = useLookStates();
  const { send, isPending } = useLookWrite();
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  const kind =
    entry.from === "kind"
      ? (looks.rows.find((r) => r.slug === entry.kind.slug) ?? entry.kind)
      : (looks.rows.find((r) => r.slug === answers.kindSlug) ?? null);
  const spaces = spaceChoices(
    kind?.workspaceId ?? null,
    (mySpaces.data ?? []).map((w) => ({ id: w.id, name: w.name }))
  );
  // The only valid space is chosen for them (design §3).
  const effective: UseItForAnswers = {
    ...answers,
    spaceId:
      answers.spaceId ??
      (answers.who === "workspace" && spaces.length === 1
        ? spaces[0]!.id
        : null),
  };
  // What the chosen space shows now: the look read in that space's lens.
  const spaceLens =
    effective.who === "workspace" && effective.spaceId && kind
      ? effective.spaceId
      : null;
  const spaceLook = trpc.profiles.kindLooks.useQuery(
    { profileSlugs: [kind?.slug ?? "-"], workspaceId: spaceLens },
    { enabled: spaceLens !== null, staleTime: 30_000, retry: false }
  );
  const cellNames = useMemo(
    () =>
      new Map(
        (looks.cells.data ?? []).map((c) => [c.typeKey, c.name] as const)
      ),
    [looks.cells.data]
  );
  const spaceAnswer =
    spaceLens && kind
      ? lookAnswersOf(
          [[kind.slug]],
          [{ isError: spaceLook.isError, data: spaceLook.data }]
        ).get(kind.slug)
      : undefined;
  const words = {
    builtInCard: t("builtIn.card"),
    builtInPage: t("builtIn.page"),
  };
  const now: PartLook | null | "failed" =
    !kind || !effective.part
      ? null
      : spaceLens
        ? spaceAnswer === undefined
          ? null
          : spaceAnswer === "failed" || spaceAnswer.status === "failed"
            ? "failed"
            : partLookOf(
                spaceAnswer[effective.part],
                effective.part,
                cellNames,
                words
              )
        : kind.look === null || kind.look === "failed"
          ? kind.look
          : kind.look[effective.part];

  return (
    <UseItForBody
      entry={entry}
      answers={effective}
      onAnswer={(patch) => {
        setAnswers((a) => ({ ...a, ...patch }));
        setNeedle("");
        setShowAll(false);
      }}
      needle={needle}
      onNeedle={setNeedle}
      showAll={showAll}
      onShowAll={() => setShowAll(true)}
      kind={kind}
      kinds={{
        data: looks.rows,
        isLoading: looks.profiles.isLoading,
        isError: looks.profiles.isError,
        retry: () => void looks.profiles.refetch(),
      }}
      looksFailed={looks.anyPageFailed}
      onRetryLooks={looks.retryPages}
      cells={{
        data: looks.cells.data ?? [],
        isLoading: looks.cells.isLoading,
        isError: looks.cells.isError,
        retry: () => void looks.cells.refetch(),
      }}
      spaces={{
        data: spaces,
        isLoading: mySpaces.isLoading,
        isError: mySpaces.isError,
        retry: () => void mySpaces.refetch(),
      }}
      now={now}
      onRetryNow={() => void spaceLook.refetch()}
      readSlugs={readSlugs}
      states={states}
      isPending={isPending}
      onConfirm={(write) => send(write, onClose)}
      onClose={onClose}
    />
  );
}

export interface UseItForBodyProps {
  entry: UseItForEntry;
  answers: UseItForAnswers;
  onAnswer: (patch: Partial<UseItForAnswers>) => void;
  needle: string;
  onNeedle: (next: string) => void;
  showAll: boolean;
  onShowAll: () => void;
  /** The kind chosen (or known): null until one is. */
  kind: KindLookRow | null;
  kinds: SheetRead<readonly KindLookRow[]>;
  /** Some kinds' looks could not be read. */
  looksFailed: boolean;
  onRetryLooks: () => void;
  cells: SheetRead<readonly CellMetaLike[]>;
  spaces: SheetRead<readonly SpaceLike[]>;
  /**
   * What the chosen place shows now for the chosen people: null while it is
   * read, "failed" when it could not be read.
   */
  now: PartLook | null | "failed";
  onRetryNow: () => void;
  readSlugs: readonly string[];
  states: ReadonlyMap<string, LookWriteState>;
  isPending: boolean;
  onConfirm: (write: LookWrite) => void;
  onClose: () => void;
}

export function UseItForBody(p: UseItForBodyProps) {
  const t = kindLooksT();
  const step = stepOf(p.answers);
  const cellName =
    p.entry.from === "cell"
      ? p.entry.cellName
      : (p.cells.data.find((c) => c.typeKey === p.answers.cellKey)?.name ??
        p.answers.cellKey ??
        "");
  return (
    <div className="flex flex-col gap-3 pb-2" data-step={step}>
      {step === "where" ? (
        <WhereStep {...p} />
      ) : (
        <>
          <BackRow
            label={t("use.answer.where", {
              kind: p.kind?.name ?? "",
              part: p.answers.part ?? "card",
            })}
            detail={p.entry.from === "kind" ? cellName : null}
            onBack={() =>
              p.onAnswer(
                p.entry.from === "cell"
                  ? { kindSlug: null, who: null, spaceId: null }
                  : { cellKey: null, who: null, spaceId: null }
              )
            }
          />
          {/* Who sees it stays in view: the confirm step opens under it. */}
          <WhoStep {...p} />
          {step === "confirm" && <ConfirmStep {...p} cellName={cellName} />}
        </>
      )}
    </div>
  );
}

/** An answered step, folded to its answer, with Back (design state b). */
function BackRow({
  label,
  detail = null,
  onBack,
}: {
  label: string;
  detail?: string | null;
  onBack: () => void;
}) {
  const t = kindLooksT();
  return (
    <div className="flex items-center gap-1 border-b border-foreground/[0.06] pb-2">
      <Button
        isIconOnly
        size="sm"
        radius="md"
        variant="light"
        aria-label={t("use.back")}
        title={t("use.back")}
        onPress={onBack}
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </Button>
      <div className="flex min-w-0 flex-col">
        <h3 className="truncate text-[12.5px] font-medium text-foreground">
          {label}
        </h3>
        {detail && (
          <span className="truncate text-[12px] text-foreground/65">
            {detail}
          </span>
        )}
      </div>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-[12.5px] font-medium text-foreground">{children}</h3>
  );
}

/** Step 1: where it is used. */
function WhereStep(p: UseItForBodyProps) {
  const t = kindLooksT();
  if (p.entry.from === "cell") {
    const part = p.entry.part;
    if (p.kinds.isError) {
      return (
        <ResourceRowError
          message={t("use.kindsFailed")}
          onRetry={p.kinds.retry}
        />
      );
    }
    const choices = kindChoices({
      rows: p.kinds.data,
      part,
      cellKey: p.entry.cellKey,
      readSlugs: p.readSlugs,
      needle: p.needle,
      states: p.states,
    });
    const shown = p.showAll ? choices : choices.slice(0, PLACES_SHOWN);
    return (
      <>
        <Heading>{t("use.where.fits")}</Heading>
        {p.kinds.isLoading ? (
          <div className="h-24 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
        ) : (
          <>
            <SearchBox
              label={t("use.search.kind")}
              value={p.needle}
              onChange={p.onNeedle}
            />
            {choices.length === 0 ? (
              <p className="text-[12.5px] text-foreground/65">
                {p.needle.trim()
                  ? t("use.none.match")
                  : t("use.none.kinds", { part })}
              </p>
            ) : (
              <PlaceList>
                {shown.map(({ row, mark, pending, pendingProposalId }) => (
                  <PlaceRow
                    key={row.slug}
                    name={t("use.answer.where", { kind: row.name, part })}
                    detail={nowWords(mark, t)}
                    mark={pending ? "pending" : mark}
                    onPick={() => p.onAnswer({ kindSlug: row.slug })}
                    requestHref={navHref("review", {
                      focus: pendingProposalId ?? undefined,
                    })}
                    onRetry={p.onRetryLooks}
                  />
                ))}
              </PlaceList>
            )}
            {shown.length < choices.length && (
              <ShowAll n={choices.length} onPress={p.onShowAll} />
            )}
            {p.looksFailed && (
              <ResourceRowError
                message={t("use.looksFailed")}
                onRetry={p.onRetryLooks}
              />
            )}
          </>
        )}
      </>
    );
  }
  const kind = p.kind ?? p.entry.kind;
  const part = p.answers.part;
  if (!part) {
    return (
      <>
        <Heading>{t("use.where.part")}</Heading>
        <PlaceList>
          {LOOK_PARTS.map((which) => (
            <PlaceRow
              key={which}
              name={
                which === "card"
                  ? t("change.part.card")
                  : t("change.part.detail")
              }
              detail={nowWords(placeMark(kind.look, which, null), t)}
              mark={placeMark(kind.look, which, null)}
              onPick={() => p.onAnswer({ part: which })}
              onRetry={p.onRetryLooks}
            />
          ))}
        </PlaceList>
      </>
    );
  }
  const now = kind.look && kind.look !== "failed" ? kind.look[part] : null;
  const options = cellChoices({
    cells: p.cells.data,
    part,
    now,
    needle: p.needle,
  });
  const shown = p.showAll ? options : options.slice(0, PLACES_SHOWN);
  const anyFor = cellChoices({ cells: p.cells.data, part, now, needle: "" });
  return (
    <>
      <BackRow
        label={t("use.answer.where", { kind: kind.name, part })}
        detail={nowWords(placeMark(kind.look, part, null), t)}
        onBack={() => p.onAnswer({ part: null })}
      />
      <Heading>{t("use.where.cellFor", { part })}</Heading>
      {p.cells.isError ? (
        <ResourceRowError
          message={t("change.cellsFailed")}
          onRetry={p.cells.retry}
        />
      ) : p.cells.isLoading ? (
        <div className="h-24 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
      ) : anyFor.length === 0 ? (
        <p className="text-[12.5px] text-foreground/65">
          {t("change.noCells")}
        </p>
      ) : (
        <>
          <SearchBox
            label={t("use.search.cell")}
            value={p.needle}
            onChange={p.onNeedle}
          />
          {options.length === 0 ? (
            <p className="text-[12.5px] text-foreground/65">
              {t("use.none.cellMatch")}
            </p>
          ) : (
            <PlaceList>
              {shown.map((c) => (
                <PlaceRow
                  key={c.typeKey}
                  name={c.name}
                  detail={null}
                  mark={null}
                  onPick={() => p.onAnswer({ cellKey: c.typeKey })}
                />
              ))}
            </PlaceList>
          )}
          {shown.length < options.length && (
            <ShowAll n={options.length} onPress={p.onShowAll} />
          )}
        </>
      )}
    </>
  );
}

function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <Input
      size="sm"
      radius="md"
      variant="bordered"
      type="search"
      aria-label={label}
      placeholder={label}
      value={value}
      onValueChange={onChange}
    />
  );
}

/** One list of places: ONE door per row (the row itself). */
function PlaceList({ children }: { children: ReactNode }) {
  return (
    <ul className="flex flex-col divide-y divide-foreground/[0.05]">
      {children}
    </ul>
  );
}

/**
 * One place: the row itself is its door. A place that cannot be picked says
 * why and offers the way on, never a dead row: one whose change already
 * waits for review opens that request; one whose look could not be read
 * offers Try again; one whose look is still being read waits. A row that
 * cannot be picked stays reachable by keyboard (`aria-disabled`, its reason
 * as its description), never `disabled`.
 */
function PlaceRow({
  name,
  detail,
  mark,
  onPick,
  requestHref,
  onRetry,
}: {
  name: string;
  /** What is there now ("Now: Deal board v2, chosen by the pod"). */
  detail: string | null;
  mark: PlaceMark | "pending" | null;
  onPick: () => void;
  /** Where the request a pending place waits on opens. */
  requestHref?: string;
  /** Read the looks again, for a place whose look could not be read. */
  onRetry?: () => void;
}) {
  const t = kindLooksT();
  const reasonId = useId();
  const chip = mark !== null && <MarkChip mark={mark} t={t} />;
  const rowClass = `flex w-full items-center justify-between gap-2 rounded-md px-1 py-2 text-left text-[12.5px] text-foreground hover:bg-foreground/[0.04] ${FOCUS_OUTLINE}`;
  const words = (line: string | null, lineId?: string) => (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-medium">{name}</span>
      {line && (
        <span
          id={lineId}
          className="truncate text-[12px] font-normal text-foreground/65"
        >
          {line}
        </span>
      )}
    </span>
  );
  // Its change already waits for review: the row opens that request.
  if (mark === "pending") {
    return (
      <li>
        <Link
          href={requestHref ?? navHref("review")}
          data-place={name}
          aria-describedby={reasonId}
          className={rowClass}
        >
          {words(detail)}
          <span className="flex items-center gap-2">
            <span id={reasonId} className="sr-only">
              {t("use.blocked.pending")}
            </span>
            {chip}
          </span>
        </Link>
      </li>
    );
  }
  // Its look is unread or could not be read: what it would replace cannot
  // be said, so it is not picked, and it says why.
  const unread = mark !== null && mark.kind === "unknown" ? mark : null;
  const reason = unread
    ? t(unread.failed ? "use.blocked.failed" : "use.blocked.reading")
    : null;
  return (
    <li className="flex items-center gap-1">
      <button
        type="button"
        aria-disabled={unread ? true : undefined}
        aria-describedby={unread ? reasonId : undefined}
        onClick={unread ? undefined : onPick}
        data-place={name}
        className={`${rowClass} min-w-0 flex-1 aria-disabled:cursor-default aria-disabled:text-foreground/65 aria-disabled:hover:bg-transparent`}
      >
        {words(reason ?? detail, unread ? reasonId : undefined)}
        {chip}
      </button>
      {unread?.failed && onRetry && (
        <Button size="sm" radius="md" variant="light" onPress={onRetry}>
          {t("use.retry")}
        </Button>
      )}
    </li>
  );
}

function MarkChip({ mark, t }: { mark: PlaceMark | "pending"; t: Words }) {
  if (mark === "pending") {
    return (
      <Chip size="sm" variant="flat" data-mark="pending">
        {t("use.mark.pending")}
      </Chip>
    );
  }
  switch (mark.kind) {
    case "replaces":
      return (
        <Chip size="sm" color="warning" variant="flat" data-mark="replaces">
          {t("use.mark.replaces")}
        </Chip>
      );
    case "adds":
      return (
        <Chip size="sm" color="primary" variant="flat" data-mark="adds">
          {t("use.mark.adds")}
        </Chip>
      );
    case "unknown":
      return (
        <Chip size="sm" variant="flat" data-mark="unknown">
          {mark.failed ? t("use.mark.failed") : t("use.mark.reading")}
        </Chip>
      );
    case "same":
      return null;
  }
}

/** What a place shows now, as its row's second line. */
function nowWords(mark: PlaceMark, t: Words): string | null {
  switch (mark.kind) {
    case "replaces":
      return t("use.now.chosen", {
        name: mark.look.name,
        who: mark.look.chosenBy ?? "other",
      });
    case "adds":
      return t("use.now.default");
    default:
      return null;
  }
}

function ShowAll({ n, onPress }: { n: number; onPress: () => void }) {
  const t = kindLooksT();
  return (
    <Button
      size="sm"
      radius="md"
      variant="light"
      className="self-start"
      onPress={onPress}
    >
      {t("use.showAll", { n })}
    </Button>
  );
}

/** Step 2: who sees it. Nothing is chosen for the person. */
function WhoStep(p: UseItForBodyProps) {
  const t = kindLooksT();
  const noSpace =
    !p.spaces.isLoading && !p.spaces.isError && p.spaces.data.length === 0;
  return (
    <div className="flex flex-col gap-2">
      <Heading>{t("use.who")}</Heading>
      <RadioGroup
        aria-label={t("use.who")}
        size="sm"
        value={p.answers.who ?? ""}
        onValueChange={(v) =>
          p.onAnswer({ who: v as LookScope, spaceId: null })
        }
      >
        <Radio value="user">{t("use.who.user")}</Radio>
        <Radio
          value="workspace"
          isDisabled={noSpace || p.spaces.isError}
          description={
            noSpace
              ? t("use.who.noSpace", { kind: p.kind?.name ?? "" })
              : undefined
          }
        >
          {p.spaces.data.length === 1
            ? t("use.who.everyoneIn", { space: p.spaces.data[0]!.name })
            : t("use.who.workspace")}
        </Radio>
        <Radio value="pod">{t("use.who.pod")}</Radio>
      </RadioGroup>
      {p.spaces.isError && (
        <ResourceRowError
          message={t("use.who.spacesFailed")}
          onRetry={p.spaces.retry}
        />
      )}
      {p.answers.who === "workspace" &&
        p.spaces.data.length !== 1 &&
        (p.spaces.isLoading ? (
          <p className="text-[12.5px] text-foreground/65">
            {t("use.who.spacesLoading")}
          </p>
        ) : (
          <Select
            size="sm"
            radius="md"
            variant="bordered"
            label={t("use.who.space")}
            placeholder={t("use.who.spacePlaceholder")}
            selectedKeys={p.answers.spaceId ? [p.answers.spaceId] : []}
            onSelectionChange={(keys) =>
              p.onAnswer({
                spaceId: Array.from(keys as Set<string>)[0] ?? null,
              })
            }
          >
            {p.spaces.data.map((s) => (
              <SelectItem key={s.id}>{s.name}</SelectItem>
            ))}
          </Select>
        ))}
    </div>
  );
}

/** Step 3: what it replaces, nearest first, and the ONE button. */
function ConfirmStep(p: UseItForBodyProps & { cellName: string }) {
  const t = kindLooksT();
  const scope = p.answers.who!;
  const spaceName =
    p.spaces.data.find((s) => s.id === p.answers.spaceId)?.name ?? "";
  const write = writeOf(p.answers, p.kind);
  const forWho = whoName(scope, p.answers.spaceId, p.spaces.data, t);
  const fresh = t("use.chain.new", { name: p.cellName, who: forWho });
  let chain: ReactNode;
  if (p.now === null) {
    chain = (
      <p className="text-[12.5px] text-foreground/65" role="status">
        {t("use.reading", { scope, space: spaceName })}
      </p>
    );
  } else if (p.now === "failed") {
    chain = (
      <ResourceRowError
        message={t("use.readFailed", { scope, space: spaceName })}
        onRetry={p.onRetryNow}
      />
    );
  } else {
    const outcome = scopeOutcome(p.now, scope);
    const current =
      outcome.kind === "adds" ? null : (
        <LookName
          look={outcome.look}
          label={t("use.chain.line", {
            name: outcome.look.name,
            who: chooserName(
              outcome.look.chosenBy,
              scope === "workspace" ? spaceName : null,
              t
            ),
          })}
          struck={outcome.kind === "replaces"}
        />
      );
    const newLine = <span className="font-medium">{fresh}</span>;
    chain = (
      <>
        <Chip
          size="sm"
          variant="flat"
          color={
            outcome.kind === "replaces"
              ? "warning"
              : outcome.kind === "adds"
                ? "primary"
                : "default"
          }
          className="self-start"
          data-callout={outcome.kind}
        >
          {outcome.kind === "replaces"
            ? t("use.mark.replacesFor", { scope, space: spaceName })
            : outcome.kind === "adds"
              ? t("use.mark.addsFor", { scope, space: spaceName })
              : t("use.mark.keeps")}
        </Chip>
        <ol
          className="flex flex-col gap-1.5 text-[12.5px] text-foreground"
          data-outcome={outcome.kind}
        >
          {outcome.kind === "keeps" ? (
            <>
              <li>{current}</li>
              <li>{newLine}</li>
            </>
          ) : (
            <>
              <li>{newLine}</li>
              {current && <li>{current}</li>}
            </>
          )}
        </ol>
        <p className="text-[12px] text-foreground/65">
          {outcome.kind === "adds"
            ? t("use.adds")
            : outcome.kind === "keeps"
              ? t("use.keeps", {
                  who: outcome.look.chosenBy ?? "other",
                  name: outcome.look.name,
                })
              : scope === "workspace"
                ? t("use.nearer.workspace", { space: spaceName })
                : scope === "pod"
                  ? t("use.nearer.pod")
                  : null}
        </p>
      </>
    );
  }
  const ready = write !== null && p.now !== null && p.now !== "failed";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10">
        {chain}
      </div>
      <p className="text-[12px] text-foreground/65">{t("use.applies")}</p>
      <div className="flex items-center gap-2 pt-1">
        <Button
          size="sm"
          radius="md"
          color="primary"
          isDisabled={!ready}
          isLoading={p.isPending}
          onPress={() => write && p.onConfirm(write)}
        >
          {t("use.submit", {
            kind: p.kind?.name ?? "",
            part: p.answers.part ?? "card",
          })}
        </Button>
        <Button size="sm" radius="md" variant="light" onPress={p.onClose}>
          {t("use.cancel")}
        </Button>
      </div>
    </div>
  );
}

/** The look there now: its cell's page is a door; struck through when replaced. */
function LookName({
  look,
  label,
  struck,
}: {
  look: PartLook;
  label: string;
  struck: boolean;
}) {
  // A link to a cell keeps the scope Display was opened in.
  const keep = useKeptFilters();
  const text = struck ? (
    <s className="text-foreground/65">{label}</s>
  ) : (
    <span>{label}</span>
  );
  return look.cellKey ? (
    <Link
      href={consoleItemHref("cells", look.cellKey, keep)}
      data-current={struck ? "struck" : "kept"}
      className={`rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
    >
      {text}
    </Link>
  ) : (
    <span data-current={struck ? "struck" : "kept"}>{text}</span>
  );
}

/** Who the new choice is for: you, the space by name, or the pod. */
function whoName(
  scope: LookScope,
  spaceId: string | null,
  spaces: readonly SpaceLike[],
  t: Words
): string {
  if (scope === "user") return t("use.chain.you");
  if (scope === "pod") return t("use.chain.pod");
  return spaces.find((s) => s.id === spaceId)?.name ?? t("use.chain.aSpace");
}

/** Who chose a look: you, a space (by name when it is known), the pod. */
function chooserName(
  chosenBy: ChosenBy | null,
  spaceName: string | null,
  t: Words
): string {
  switch (chosenBy) {
    case "you":
      return t("use.chain.you");
    case "space":
      return spaceName || t("use.chain.aSpace");
    case "pod":
      return t("use.chain.pod");
    default:
      return t("chosen.builtIn");
  }
}
