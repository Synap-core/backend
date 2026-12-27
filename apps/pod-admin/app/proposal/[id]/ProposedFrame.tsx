"use client";

/**
 * The proposed state drawn ON the document (wave 7 slice 1, design fe9803a4
 * §2.5, §3.4). One object on the page's own surface, never a card in the
 * card: the frame is the object's edge.
 *
 *   ProposedFrame  a dashed accent outline while it is your call (`rq-proposed`),
 *                  none once applied, a muted dash once set aside; its top row
 *                  carries the corner mark (glyph + words) and the object's door.
 *   DecidedLine    "✓ Approved by you · 5 min ago · Undo · Open": the one line a
 *                  decided request shows above the document. Undo stays while
 *                  the pod can take the change back (`revertable`), and asks once
 *                  past the receipt's window.
 * The rules are in `document-layer-model.ts`; this only draws them.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { ArrowRight, Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { formatRelative } from "@synap-core/types/value-format";
import { ExitLink } from "../../../lib/exit-link";
import { openIn } from "../../../lib/open-in";
import { useConsoleLocale } from "../../../lib/i18n/locale-provider";
import { toneMarkClass } from "../../_lib/tone";
import Link from "next/link";
import {
  UNDO_WINDOW_MS,
  typedDetail,
  type DecisionError,
} from "../../_lib/receipt/decision-receipt";
import {
  showReceipt,
  useUndoDecision,
} from "../../_lib/receipt/decision-receipt-toast";
import { trpc } from "../../../lib/trpc";
import { navHref } from "../../../lib/console-nav";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { proposalPageT } from "./copy";
import { Dot } from "../../_lib/object/proposed/change-line";
import {
  undoNeedsConfirm,
  type FrameState,
  type ObjectLayerOp,
} from "@synap-core/types/proposals/readings";
import { cornerMarkWords, type DecidedLineView } from "./document-layer-model";

const FRAME_CLASS: Record<FrameState, string> = {
  proposed: "rq-proposed",
  applied: "",
  "set-aside": "rq-proposed rq-proposed-aside",
};

/** The corner mark: the change's glyph and its words, never colour alone. */
export function CornerMark({ layer }: { layer: ObjectLayerOp }) {
  const Glyph =
    layer.op === "create"
      ? Plus
      : layer.op === "move"
        ? ArrowRight
        : layer.op === "delete"
          ? Trash2
          : Pencil;
  return (
    <span
      data-proposed-mark={layer.op}
      className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 type-meta font-medium ring-1 ring-inset ${toneMarkClass("primary")}`}
    >
      <Glyph aria-hidden className="h-3 w-3" strokeWidth={2.4} />
      {cornerMarkWords(layer)}
    </span>
  );
}

export function ProposedFrame({
  state,
  layer,
  aside,
  children,
}: {
  state: FrameState;
  /** What the request does: its corner mark, drawn while it is to decide. */
  layer: ObjectLayerOp;
  /** The top row's other end: the object's door, the drift mark. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  const mark = state === "proposed" ? <CornerMark layer={layer} /> : null;
  return (
    <section
      data-proposed-frame={state}
      className={`flex min-w-0 flex-col gap-3 ${FRAME_CLASS[state]} ${
        state === "set-aside" ? "text-foreground/60" : ""
      }`}
    >
      {(mark || aside) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {mark ?? <span />}
          {aside && (
            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              {aside}
            </span>
          )}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * The request's own page, as a details page (`?details=1`): the full
 * request, never the object it opens on. The door a decided request's line
 * on its object gives to everything about it.
 */
export function requestDetailsHref(proposalId: string): string {
  return `${openIn({ kind: "object", objectKind: "proposal", id: proposalId }).href}?details=1`;
}

export function DecidedLine({
  view,
  proposalId,
  decidedAt,
  open,
  details = null,
  takeFocus = false,
  onUndone,
}: {
  view: DecidedLineView;
  proposalId: string;
  /** When it was decided (`reviewedAt`, else the row's last change). */
  decidedAt: string | Date | null;
  /** The document's door, once it exists. */
  open: { kind: string; id: string } | null;
  /**
   * The request whose details page the line opens (`?details=1`): on an
   * object's page with no history line, where the request is otherwise
   * said by this line alone.
   */
  details?: string | null;
  /**
   * Decided here, the line itself takes the keyboard focus the pressed
   * button had (it unmounted; review 0d30741a), never its Undo: a second
   * Enter on the spot would take the decision back (review 8a3cf0d7). Undo
   * is one Tab away.
   */
  takeFocus?: boolean;
  /** The pod answered the Undo: the host reads the request again. */
  onUndone: () => void;
}) {
  const locale = useConsoleLocale();
  const lineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takeFocus) lineRef.current?.focus();
  }, [takeFocus]);
  const Mark = view.mark === "approved" ? Check : X;
  const when = decidedAt
    ? formatRelative(decidedAt, Date.now(), { locale })
    : "";
  return (
    <div
      ref={lineRef}
      tabIndex={takeFocus ? -1 : undefined}
      data-decided-line={view.mark}
      // Focused, it is read once; a live region too would say it twice.
      aria-live={takeFocus ? undefined : "polite"}
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 type-caption text-foreground/80"
    >
      <Mark
        aria-hidden
        className={`h-4 w-4 shrink-0 ${
          view.mark === "approved" ? "text-success" : "text-foreground/60"
        }`}
        strokeWidth={2.4}
      />
      <span className="font-medium text-foreground">{view.words}</span>
      {view.kept && (
        <>
          <Dot />
          <span data-decided-kept="">{view.kept}</span>
        </>
      )}
      {when && (
        <>
          <Dot />
          <span>{when}</span>
        </>
      )}
      {view.undo && (
        <>
          <Dot />
          <UndoControl
            proposalId={proposalId}
            decidedAt={decidedAt}
            onUndone={onUndone}
          />
        </>
      )}
      {view.rule && <RuleDoors ruleId={view.rule.id} onUndone={onUndone} />}
      {details && (
        <>
          <Dot />
          <Link
            data-request-details={details}
            href={requestDetailsHref(details)}
            className="type-caption text-foreground/80 underline-offset-2 hover:underline"
          >
            {proposalPageT()("decided.details")}
          </Link>
        </>
      )}
      {open && (
        <>
          <Dot />
          <span data-outcome-open={open.id}>
            <ExitLink
              exit={openIn({
                kind: "object",
                objectKind: open.kind,
                id: open.id,
              })}
              label={resolveActionLabel("open", "imperative")}
            />
          </span>
        </>
      )}
    </div>
  );
}

/**
 * The doors of the rule that decided a request (design c38564eb §4): "Undo
 * rule" takes the rule back through the existing door
 * (`governanceRules.revoke`) and leaves this request as it is (it keeps its
 * own Undo); "Edit rule" opens it in Approvals. A pod admin's: the rule door
 * refuses anyone else, so a member reads the rule's name only.
 */
function RuleDoors({
  ruleId,
  onUndone,
}: {
  ruleId: string;
  onUndone: () => void;
}) {
  const t = proposalPageT();
  const mayRule = useConsoleRole() === "admin";
  const revoke = trpc.governanceRules.revoke.useMutation();
  const [gone, setGone] = useState(false);
  if (!mayRule) return null;
  const undoRule = async () => {
    try {
      await revoke.mutateAsync({ id: ruleId });
      setGone(true);
      showReceipt({
        title: t("decided.ruleUndone"),
        description: t("decided.ruleUndoneHint"),
        tone: "success",
        undo: false,
      });
      onUndone();
    } catch (err) {
      showReceipt({
        title: t("decided.ruleUndoFailed"),
        ...(typedDetail(err as DecisionError)
          ? { description: typedDetail(err as DecisionError) }
          : {}),
        tone: "danger",
        undo: false,
      });
    }
  };
  return (
    <>
      {!gone && (
        <>
          <Dot />
          <Button
            size="sm"
            variant="light"
            radius="md"
            data-verb="undo-rule"
            className="h-7 min-w-0 px-2 type-caption"
            isLoading={revoke.isPending}
            onPress={() => void undoRule()}
          >
            {t("decided.undoRule")}
          </Button>
        </>
      )}
      <Dot />
      <Link
        data-rule-open={ruleId}
        href={navHref("approvals", { focus: ruleId })}
        className="type-caption text-foreground/80 underline-offset-2 hover:underline"
      >
        {t("decided.editRule")}
      </Link>
    </>
  );
}

function UndoControl({
  proposalId,
  decidedAt,
  onUndone,
}: {
  proposalId: string;
  decidedAt: string | Date | null;
  onUndone: () => void;
}) {
  const t = proposalPageT();
  const { undo, pending } = useUndoDecision();
  const [asking, setAsking] = useState(false);
  const run = async () => {
    await undo(proposalId, "approve");
    setAsking(false);
    onUndone();
  };
  if (asking) {
    return (
      <span
        data-undo-confirm=""
        className="flex min-w-0 flex-wrap items-center gap-2"
      >
        <span>{t("decided.undoConfirm")}</span>
        <Button
          size="sm"
          variant="flat"
          radius="md"
          data-verb="undo-confirm"
          isLoading={pending}
          onPress={() => void run()}
        >
          {t("decided.undo")}
        </Button>
        <Button
          size="sm"
          variant="light"
          radius="md"
          data-verb="undo-keep"
          isDisabled={pending}
          onPress={() => setAsking(false)}
        >
          {t("decided.undoKeep")}
        </Button>
      </span>
    );
  }
  return (
    <Button
      size="sm"
      variant="light"
      radius="md"
      data-verb="undo"
      className="h-7 min-w-0 px-2 type-caption"
      isLoading={pending}
      onPress={() => {
        if (undoNeedsConfirm(decidedAt, Date.now(), UNDO_WINDOW_MS)) {
          setAsking(true);
          return;
        }
        void run();
      }}
    >
      {t("decided.undo")}
    </Button>
  );
}
