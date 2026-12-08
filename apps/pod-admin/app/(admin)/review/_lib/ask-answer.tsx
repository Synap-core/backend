"use client";

/**
 * An agent's question, answered in Review's detail column — one control per
 * ask mode, through the pod's own slot doors:
 *
 *   confirm / choose / form / no ask → `focusSessions.answerOutput`
 *   act                              → `attestOutput` ("I did this") ·
 *                                      `unblockOutput` ("Not mine")
 *   a relay waiting on the tap       → `answerOutput` `confirmRelayed` ·
 *                                      `rejectRelayed` ("Not what I said")
 *   provide                          → `provideOptions`, then `answerOutput`
 *                                      with a reference: one of the person's
 *                                      own vault secrets (a new one is added
 *                                      in the app), a connection (or a new
 *                                      one, which the pod answers with by
 *                                      itself), or an uploaded file
 *   every mode                       → `askAboutSlot`, then the session room
 *
 * The shapes and checks are `ask-detail.ts` (pure, tested); the rules and the
 * words are `@synap-core/types/ask`, the same the desktop and phone apps use.
 * Every call carries the fingerprint of the ask the reader SAW: when the
 * agent re-asks underneath, the pod refuses it as stale, and so does this
 * detail — it says the question changed and offers the current one, keeping
 * nothing the reader did not see.
 *
 * The doors refuse an agent key and anyone but the session's owner; such a
 * refusal is shown as the pod words it.
 */

import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";
import {
  Alert,
  Button,
  Chip,
  Input,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  Spinner,
  Switch,
  Textarea,
  addToast,
} from "@heroui/react";
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronRight,
  FileUp,
  TriangleAlert,
  Plug,
  StickyNote,
  Undo2,
  X,
} from "lucide-react";
import {
  ASK_COPY,
  askFingerprint,
  classifyAskRefusal,
  provideAcceptAttribute,
  type AskCardAnswer,
  type AskCardAsker,
  type AskSettleKind,
} from "@synap-core/types/ask";
import { POD_URL, trpc } from "../../../../lib/trpc";
import {
  redirectToLogin,
  redirectToLoginIfUnauthorized,
} from "../../../../lib/auth-redirect";
import { humanizeBytes, readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";
import { openIn, type Exit } from "../../../../lib/open-in";
import {
  ExitFallback,
  ExitLink,
  externalProps,
  rowHref,
  useAppOpenAttempt,
  usePlacedExit,
} from "../../../../lib/exit-link";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { toneMarkClass, toneTextClass } from "../../../_lib/tone";
import { chipColor } from "../../../apps/_lib/app-view";
import { ErrorNote } from "../../../_lib/copy-button";
import { ResourceRowSkeleton } from "../../components/resource-row";
import {
  OTHER_KEY,
  answerCall,
  askStaleness,
  askView,
  relayCall,
  relayWaitingView,
  slotRefOf,
  withSlotLabel,
  formFieldErrors,
  initialFormDraft,
  slotCall,
  type AnswerCall,
  type AskControlView,
  type AskSlot,
  type ChooseOptionView,
  type FormDraft,
  type FormFieldView,
  type LookedAtItem,
  type RelayWaitingView,
} from "./ask-detail";
import {
  connectedReceipt,
  provideReceipt,
  provideSheet,
  type ConnectionSheet,
  type FileSheet,
  type ProvideReceipt,
} from "./provide-options";
import {
  CONNECT_IDLE,
  CONNECT_POLL_MS,
  connectNoteWords,
  connectReducer,
  connectSessionCall,
  safeConnectLink,
  waitingWords,
  type ConnectEvent,
  type ConnectWait,
} from "./provide-connect";
import { AskContext } from "./ask-context";
import {
  OpenInAppLink,
  RADIO_CARD,
  SECTION_LABEL,
  type ControlsProps,
  type DoorError,
  type ProvideControlProps,
} from "./ask-kit";
import { SecretFacts, SecretProvide } from "./secret-provide";
import { SecretHandedOver } from "./secret-handed-over";
import { RefuseSheet, RefuseTrigger } from "../../../_lib/request/refuse-sheet";
import {
  DECISION_VERB,
  DecisionBarSlot,
  DecisionFooter,
  InDecisionBar,
} from "../../../_lib/request/decision-footer";
import type { RequestStory } from "@synap-core/types/needs-you";
import {
  RequestStoryView,
  StoryDepth,
  RequestHead,
  storyHeadParts,
  type StoryRead,
} from "../../../_lib/request/request-story-view";
import { fileProblem, uploadProvidedFile } from "./provide-file";

/** How a card settled: the receipt a host may draw ("Answer sent", "Marked as done"…). */
export type { AskSettleKind };

export interface AskAnswerProps {
  /** The question as it read when the reader opened it. */
  slot: AskSlot;
  /** The question as the pod holds it now (null = no longer owed). */
  live: AskSlot | null;
  /** Answered, done or handed back: the page closes this and moves on. */
  onSettled: (kind: AskSettleKind) => void;
  onClose: () => void;
  /**
   * The asker's door to its session. Off on the session's own page, where it
   * would lead back to where the reader already is.
   */
  sessionDoor?: boolean;
  /**
   * Draw the question here. Off where the frame around it already names the
   * question (Review's detail), so it is read once.
   */
  showHeading?: boolean;
  /**
   * Draw the agent's why under it. Off where the line above already says what
   * is asked (a criterion's grade under its own statement, in a session's rail).
   */
  showContext?: boolean;
  /**
   * The page already shows the answer as it lands (an embedded card keeps its
   * own receipt): skip the success toast. Refusals still toast. Default off.
   */
  quietReceipt?: boolean;
  /**
   * Draw the door to the asker's conversation ("Open the conversation", under
   * More about this request). Off where the card sits inside a document.
   * Default on.
   */
  showTalk?: boolean;
  /**
   * The request's story (Review's detail): the ask is drawn inside it, its
   * asker in the story's head. Absent (a session's own page): the ask alone.
   */
  story?: { story: RequestStory | null; read: StoryRead };
  /** The host's pin for the decision bar (the story's footer). */
  barClassName?: string;
}

/** Every read an answer changes: the rows, the badges, Sessions, Home. */
export function refreshAfterAnswer(
  utils: ReturnType<typeof trpc.useUtils>,
  sessionId: string
): void {
  void utils.signals.invalidate();
  void utils.focusSessions.owed.invalidate();
  void utils.focusSessions.get.invalidate({ id: sessionId });
  void utils.focusSessions.browse.invalidate();
  void utils.diagnose.global.invalidate();
}

export function AskAnswer({
  slot,
  live,
  onSettled,
  onClose,
  sessionDoor = true,
  showHeading = true,
  showContext = true,
  quietReceipt = false,
  showTalk = true,
  story,
  barClassName = "",
}: AskAnswerProps) {
  // What the reader sees stays put until they choose to see the new question:
  // a poll must never swap the options under a half-made answer.
  const [seen, setSeen] = useState(slot);
  const staleness = askStaleness(seen, live);
  const view = askView(seen);
  const [failure, setFailure] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  /** A secret was handed over with a read: show what became of it. */
  const [handedOver, setHandedOver] = useState(false);
  const rt = useT(REQUEST_CATALOGS);
  /** The Refuse sheet is open in place of the controls. */
  const [refusing, setRefusing] = useState(false);

  const utils = trpc.useUtils();

  function refresh() {
    refreshAfterAnswer(utils, seen.sessionId);
  }

  function settled(receipt: ProvideReceipt, kind: AskSettleKind = "answered") {
    if (!quietReceipt) addToast({ color: "success", ...receipt });
    refresh();
    onSettled(kind);
  }

  /** `kept`: said with the refusal when something already went through. */
  function refused(err: DoorError, kept: string | null = null) {
    if (redirectToLoginIfUnauthorized(err)) return;
    const refusal = classifyAskRefusal(withSlotLabel(err.message, seen));
    if (refusal.kind === "failed") {
      setFailure(kept ? `${refusal.message} ${kept}` : refusal.message);
      return;
    }
    // Stale is not a failure: re-read, and say so calmly. A changed question
    // shows the banner below once the fresh read lands.
    addToast({
      title:
        refusal.kind === "ask_changed" ? ASK_COPY.askChanged : ASK_COPY.movedOn,
      ...(kept ? { description: kept } : {}),
      color: "default",
    });
    refresh();
    if (refusal.kind === "moved_on") onClose();
  }

  /** Said with a refused provide answer: what already went through stays. */
  const keptIfRefused = useRef<string | null>(null);
  const answer = trpc.focusSessions.answerOutput.useMutation({
    onSuccess: (data, call) => {
      const value = call.value;
      if (value?.type === "declined") {
        // The agent reads the same words: the answer's own summary.
        settled({ title: ASK_COPY.refusedReceipt(value.reason) }, "refused");
        return;
      }
      const grant = "secretGrant" in data ? data.secretGrant : undefined;
      if (
        value?.type === "provide" &&
        value.ref.kind === "secret" &&
        grant?.status === "granted"
      ) {
        // A secret an agent may now read: the card stays to say what became
        // of it (read how often, until when) and to take it back.
        addToast({
          color: "success",
          ...provideReceipt("secret", { secretGrant: grant }, Date.now()),
        });
        refresh();
        setHandedOver(true);
        return;
      }
      settled(
        value?.type === "provide"
          ? provideReceipt(
              value.ref.kind,
              // Only an answered provide carries the grant; a correction never does.
              "secretGrant" in data ? data : {},
              Date.now()
            )
          : { title: rt("ask.sent") }
      );
    },
    // A refused file answer leaves the uploaded file where it was saved.
    onError: (err, call) =>
      refused(
        err,
        call.value?.type === "provide" && call.value.ref.kind === "file"
          ? keptIfRefused.current
          : null
      ),
  });
  const attest = trpc.focusSessions.attestOutput.useMutation({
    onSuccess: () => settled({ title: rt("ask.markedDone") }, "attested"),
    onError: (err) => refused(err),
  });
  const handBack = trpc.focusSessions.unblockOutput.useMutation({
    onSuccess: () => settled({ title: rt("ask.handedBack") }, "handed-back"),
    onError: (err) => refused(err),
  });
  // A relay waiting on the tap: Confirm makes it the person's answer; "Not
  // what I said" drops it and the question is theirs to answer here.
  const [relayDropped, setRelayDropped] = useState(false);
  const relay = trpc.focusSessions.answerOutput.useMutation({
    onSuccess: (_data, call) => {
      if ("confirmRelayed" in call && call.confirmRelayed) {
        settled({ title: ASK_COPY.relayConfirmedReceipt(view.heading) });
        return;
      }
      setRelayDropped(true);
      refresh();
    },
    onError: (err) => refused(err),
  });
  const relayWaiting = relayDropped ? null : relayWaitingView(seen);
  const askAbout = trpc.focusSessions.askAboutSlot.useMutation({
    onSuccess: () => {
      setAsked(true);
      void utils.focusSessions.get.invalidate({ id: seen.sessionId });
    },
    onError: (err) => refused(err),
  });
  const busy =
    answer.isPending ||
    relay.isPending ||
    attest.isPending ||
    handBack.isPending ||
    askAbout.isPending;

  function send(call: AnswerCall) {
    setFailure(null);
    answer.mutate(call);
  }

  // A secret ask's sheet (the same `provideOptions` read its control makes,
  // cached): what the agent declared, for the story's depth.
  const isSecret =
    view.control.mode === "provide" && view.control.kind === "secret";
  // The decision bar's verb row, once drawn (`DecisionFooter` `verbsSlot`).
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null);
  const secretOptions = trpc.focusSessions.provideOptions.useQuery(
    {
      sessionId: seen.sessionId,
      expectedLabel: slotRefOf(seen),
      askFingerprint: askFingerprint(seen.ask),
    },
    { enabled: !!story && isSecret, retry: false, staleTime: 30_000 }
  );
  const secretSheetRead = secretOptions.data
    ? provideSheet(secretOptions.data)
    : null;
  const secretSheet =
    secretSheetRead?.kind === "secret" ? secretSheetRead : null;

  const roomExit = openIn({
    kind: "object",
    objectKind: "session",
    id: seen.sessionId,
    view: "room",
  });
  // A chip whose object only opens in the desktop app: the install hatch,
  // once, under the chips — not once per chip.
  const lookedAtDesktop = view.lookedAt
    .map((item) =>
      openIn({ kind: "object", objectKind: item.kind, id: item.id })
    )
    .find((exit) => exit.isDesktopLink);

  // A choose drawn as ONE recommendation draws "Not now…" on its lead's own
  // row (founder, 8 Dec 2026), in every host: the decision bar keeps no verb
  // of its own for it.
  const leadsWithRecommendation =
    view.control.mode === "choose" &&
    view.control.presentation === "recommendation" &&
    view.control.options.some((o) => o.key === view.control.initialKey);
  // "Refuse…", the same trigger on every mode, beside the control's verb.
  const refuseTrigger = (
    <RefuseTrigger
      kind={
        view.control.mode === "provide" && view.control.kind === "secret"
          ? "secret"
          : "ask"
      }
      // One recommendation's way out reads as a deferral; the sheet is the same.
      label={
        view.control.mode === "choose" &&
        view.control.presentation === "recommendation"
          ? ASK_COPY.notNow
          : undefined
      }
      isDisabled={busy || staleness === "changed"}
      onPress={() => setRefusing(true)}
    />
  );
  /**
   * What refusing does, one sentence (the shared card's). Said in the Refuse
   * sheet, where the person decides to refuse, never as a standing line on
   * the card (founder, 8 Dec 2026).
   */
  const consequence =
    staleness !== "gone" && !handedOver ? view.refuse.consequence : null;
  const handedOverBlock = handedOver ? (
    <SecretHandedOver
      slot={slotCall(seen)}
      onDone={() => onSettled("answered")}
    />
  ) : null;
  // The head: the question, who asked and how old it is right under it, then
  // the why, unlabelled and clamped to two lines (founder, 8 Dec 2026).
  const headBlock = (
    <div className="flex flex-col gap-2">
      {showHeading && (
        <h3 className="line-clamp-2 text-balance font-heading text-[17px] font-medium leading-snug text-foreground">
          {view.heading}
        </h3>
      )}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-foreground/80">
        {view.asker && !story && (
          <>
            <AskerMark asker={view.asker} sessionDoor={sessionDoor} />
            <span aria-hidden>·</span>
          </>
        )}
        <span
          aria-hidden
          className={`tabular-nums ${toneTextClass(view.ageFate.tone)}`}
        >
          {view.ageFate.label}
        </span>
        <span className="sr-only">{view.ageFate.spoken}</span>
      </p>
      {showContext && view.context && (
        <AskContext context={view.context} clamp />
      )}
      {view.claimedDone && (
        <p className="text-[13px] text-foreground/80">
          {rt("ask.claimedDone")}
        </p>
      )}
    </div>
  );
  const lookedAtBlock = (
    <>
      {view.lookedAt.length > 0 && (
        <Section label={ASK_COPY.lookedAt}>
          <div className="flex flex-wrap gap-1.5">
            {view.lookedAt.map((item) => (
              <LookedAtChip key={`${item.kind}:${item.id}`} item={item} />
            ))}
          </div>
          {lookedAtDesktop && (
            <ExitFallback exit={lookedAtDesktop} showWeb={false} />
          )}
        </Section>
      )}
    </>
  );
  const decisionBlock = (
    <>
      {staleness === "changed" && live && (
        <Alert
          color="warning"
          variant="flat"
          title={ASK_COPY.askChanged}
          endContent={
            <Button
              size="sm"
              variant="flat"
              onPress={() => {
                setSeen(live);
                setFailure(null);
              }}
            >
              {rt("ask.showCurrent")}
            </Button>
          }
        />
      )}

      {staleness === "gone" ? (
        <Alert color="default" variant="flat" title={ASK_COPY.movedOn}>
          {rt("ask.movedOnBody")}
        </Alert>
      ) : (
        <>
          {failure && (
            <Alert
              color="danger"
              variant="flat"
              title={ASK_COPY.failedTitle}
              onClose={() => setFailure(null)}
            >
              {failure}
            </Alert>
          )}
          {relayDropped && (
            // The one-line receipt: nothing was recorded, and the ask below
            // is the person's to answer in their own words.
            <p role="status" className="text-[12.5px] text-foreground/70">
              {ASK_COPY.relayRejectedReceipt}
            </p>
          )}
          {refusing ? (
            // ONE Refuse sheet for every request (`RefuseSheet`): reasons
            // fitted to the ask, the person's own words, Keep it open.
            <RefuseSheet
              kind={
                view.control.mode === "provide" &&
                view.control.kind === "secret"
                  ? "secret"
                  : "ask"
              }
              busy={busy || staleness === "changed"}
              pending={
                answer.isPending && answer.variables?.value?.type === "declined"
              }
              consequence={consequence}
              onRefuse={(reason) => {
                const built = answerCall(seen, { type: "declined", reason });
                if (!built.ok) {
                  setFailure(built.message);
                  return;
                }
                send(built.call);
              }}
              onCancel={() => setRefusing(false)}
            />
          ) : relayWaiting ? (
            <RelayWaiting
              view={relayWaiting}
              busy={busy || staleness === "changed"}
              pressed={
                relay.isPending
                  ? relay.variables && "confirmRelayed" in relay.variables
                    ? "confirm"
                    : "reject"
                  : null
              }
              onPress={(act) => {
                setFailure(null);
                relay.mutate(relayCall(seen, act));
              }}
            />
          ) : (
            <Controls
              // A new question is a new form: nothing typed against the old
              // one carries over.
              key={`${seen.sessionId}:${seen.label}:${JSON.stringify(seen.ask)}`}
              slot={seen}
              control={view.control}
              busy={busy || staleness === "changed"}
              // A refusal in flight is not an answer: Give does not spin.
              pending={
                answer.isPending && answer.variables?.value?.type !== "declined"
              }
              // In the story, Refuse is the decision bar's (a secret's Give
              // joins it there, `InDecisionBar`); alone, it sits by the verb.
              // A recommendation keeps "Not now…" on its lead's row in both.
              refuse={
                story && !isSecret && !leadsWithRecommendation
                  ? undefined
                  : refuseTrigger
              }
              // Review's detail holds one request: its answer takes focus.
              focusLead={!!story}
              onAnswer={(draft) => {
                const built = answerCall(seen, draft);
                if (!built.ok) {
                  setFailure(built.message);
                  return built.fieldErrors ?? null;
                }
                send(built.call);
                return null;
              }}
              onAttest={() => {
                setFailure(null);
                attest.mutate(slotCall(seen));
              }}
              attesting={attest.isPending}
              onHandBack={() => {
                setFailure(null);
                handBack.mutate({
                  sessionId: seen.sessionId,
                  expectedLabel: slotRefOf(seen),
                });
              }}
              handingBack={handBack.isPending}
              onProvide={(ref, extras) => {
                const built = answerCall(seen, { type: "provide", ref });
                if (!built.ok) {
                  setFailure(built.message);
                  return;
                }
                keptIfRefused.current = extras?.keptIfRefused ?? null;
                const expectedGranteeId = extras?.expectedGranteeId;
                send({
                  ...built.call,
                  ...(expectedGranteeId ? { expectedGranteeId } : {}),
                  ...(extras?.secretUses
                    ? { secretUses: extras.secretUses }
                    : {}),
                });
              }}
              onStale={refused}
              onFailure={setFailure}
              onConnected={(serviceName) =>
                settled(connectedReceipt(serviceName))
              }
              onAskWhatFor={() =>
                askAbout.mutate({
                  ...slotCall(seen),
                  note: rt("secret.askWhatForNote"),
                })
              }
              askedWhatFor={asked}
            />
          )}
        </>
      )}
    </>
  );
  // The asker's conversation is its session's room: talking it through
  // happens there (founder, 8 Dec 2026: no "Message the AI" on the card).
  // Its door sits under More; once "Ask what for" has gone there, a receipt
  // says so in plain view, with the door.
  const conversationDoor = showTalk ? (
    <div data-ask-conversation="">
      <ExitLink exit={roomExit} label={rt("ask.openConversation")} />
    </div>
  ) : null;
  const askedReceipt = asked ? (
    <div role="status" className="flex flex-col gap-1">
      <p className="text-[13px] text-foreground/80">{rt("ask.messageSent")}</p>
      <ExitLink exit={roomExit} label={rt("ask.openConversation")} />
    </div>
  ) : null;

  if (story) {
    // The ask as ONE story (option B), in the frame a proposal uses too: who
    // asked and for what in the head (with the ask's age and what silence
    // does), the question's answer in Now, what it unblocks in Next, the
    // decision bar as the story's footer; what the agent looked at, what it
    // declared for a secret and the conversation behind More.
    // The bar's verbs: Refuse, beside the control's own verb when it has
    // state to keep (a secret's Give lands here through `InDecisionBar`).
    // Nothing while the Refuse sheet is open or nothing is left to decide,
    // and nothing for a recommendation, whose "Not now…" sits on its lead's
    // row: then the bar is not drawn at all.
    const barVerbs =
      !refusing &&
      !isSecret &&
      !leadsWithRecommendation &&
      !handedOverBlock &&
      staleness !== "gone"
        ? refuseTrigger
        : null;
    return (
      <DecisionBarSlot.Provider value={barSlot}>
        <div className="pb-4">
          <RequestStoryView
            story={story.story}
            read={story.read}
            head={
              // ONE head (founder, 17 Nov 2026): agent, for you, session and
              // age as chips; what silence does stays a quiet line.
              <RequestHead
                parts={storyHeadParts(story.story, {
                  name: null,
                  text: rt("head.forYou"),
                  you: true,
                })}
                extra={
                  <span
                    data-ask-fate=""
                    className={`text-[12.5px] ${toneTextClass(view.ageFate.tone)}`}
                  >
                    {view.ageFate.fateLabel}
                  </span>
                }
              />
            }
            footer={
              barVerbs || isSecret ? (
                <DecisionFooter
                  verbs={barVerbs}
                  verbsSlot={setBarSlot}
                  className={`sticky ${barClassName}`}
                />
              ) : undefined
            }
            depth={
              <StoryDepth>
                {lookedAtBlock}
                {secretSheet && (
                  <SecretFacts sheet={secretSheet} sessionId={seen.sessionId} />
                )}
                {conversationDoor}
              </StoryDepth>
            }
          >
            {((showContext && view.context) || view.claimedDone) && (
              <div className="flex flex-col gap-2">
                {showContext && view.context && (
                  <AskContext context={view.context} clamp />
                )}
                {view.claimedDone && (
                  <p className="text-[13px] text-foreground/80">
                    {rt("ask.claimedDone")}
                  </p>
                )}
              </div>
            )}
            {handedOverBlock ?? decisionBlock}
            {askedReceipt}
          </RequestStoryView>
        </div>
      </DecisionBarSlot.Provider>
    );
  }

  // Alone (a session's Needs you, a document): the head, the decision, then
  // ONE fold for depth, as in Review's story (`StoryDepth`).
  const hasDepth = view.lookedAt.length > 0 || conversationDoor !== null;
  return (
    <div className="flex flex-col gap-4 pb-4">
      {headBlock}
      {handedOverBlock ?? decisionBlock}
      {askedReceipt}
      {hasDepth && (
        <StoryDepth>
          {lookedAtBlock}
          {conversationDoor}
        </StoryDepth>
      )}
    </div>
  );
}

/**
 * An answer an agent relayed from a chat, waiting for the person's tap: the
 * mark that says so, the answer Confirm records as the headline with their
 * own words under it, and Confirm · "Not what I said" as an EQUAL pair — a heavier Confirm would be the console nudging a commitment
 * (a deploy, a spend) through on someone else's account of what was said.
 */
function RelayWaiting({
  view,
  busy,
  pressed,
  onPress,
}: {
  view: RelayWaitingView;
  busy: boolean;
  pressed: "confirm" | "reject" | null;
  onPress: (act: "confirm" | "reject") => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <p
          className={`text-[12.5px] font-medium ${toneTextClass(view.mark.tone)}`}
        >
          {view.mark.label}
        </p>
        {view.recorded && (
          <p className="text-pretty text-[15px] font-medium leading-snug text-foreground">
            {view.recorded}
          </p>
        )}
        {view.said && (
          <blockquote className="text-pretty text-[13px] leading-relaxed text-foreground/80">
            {view.said}
          </blockquote>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="bordered"
          className="min-h-10 transition-transform active:scale-[0.96]"
          startContent={
            pressed !== "confirm" && <Check className="h-4 w-4" aria-hidden />
          }
          isLoading={pressed === "confirm"}
          isDisabled={busy}
          onPress={() => onPress("confirm")}
        >
          {ASK_COPY.confirmRelayed}
        </Button>
        <Button
          variant="bordered"
          className="min-h-10 transition-transform active:scale-[0.96]"
          startContent={
            pressed !== "reject" && <Undo2 className="h-4 w-4" aria-hidden />
          }
          isLoading={pressed === "reject"}
          isDisabled={busy}
          onPress={() => onPress("reject")}
        >
          {ASK_COPY.notWhatISaid}
        </Button>
      </div>
    </div>
  );
}

/**
 * Who asked, as a mark: the agent by name (its session is the door), or what
 * raised the ask when no agent did (the cause's own door). Never a sentence.
 */
function AskerMark({
  asker,
  sessionDoor,
}: {
  asker: AskCardAsker;
  sessionDoor: boolean;
}) {
  const exit =
    asker.kind === "agent"
      ? sessionDoor && asker.sessionId
        ? openIn({ kind: "object", objectKind: "session", id: asker.sessionId })
        : null
      : asker.cause.ref
        ? openIn({
            kind: "object",
            objectKind: asker.cause.ref.kind,
            id: asker.cause.ref.id,
          })
        : null;
  const label = asker.kind === "agent" ? asker.name : asker.label;
  const body = (
    <>
      {asker.kind === "agent" && (
        <Bot className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
      )}
      <span className="truncate">{label}</span>
    </>
  );
  return exit ? (
    <ExitMark exit={exit}>{body}</ExitMark>
  ) : (
    <span className="inline-flex min-w-0 items-center gap-1 text-foreground/80">
      {body}
    </span>
  );
}

/** A mark that opens its door, plain text where nothing opens it here. */
function ExitMark({ exit, children }: { exit: Exit; children: ReactNode }) {
  const placed = usePlacedExit(exit);
  const open = useAppOpenAttempt(placed);
  const href = rowHref(placed);
  const cls = "inline-flex min-w-0 items-center gap-1 text-foreground/80";
  return href ? (
    <>
      <a
        href={href}
        {...externalProps(href)}
        onClick={open.onOpen}
        className={`${cls} rounded-sm underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
      >
        {children}
      </a>
      {open.offer}
    </>
  ) : (
    <span className={cls}>{children}</span>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <div className={SECTION_LABEL}>{label}</div>
      {children}
    </div>
  );
}

/** One thing the agent read, as a door — plain text where nothing opens it. */
function LookedAtChip({ item }: { item: LookedAtItem }) {
  const placed = usePlacedExit(
    openIn({ kind: "object", objectKind: item.kind, id: item.id })
  );
  const open = useAppOpenAttempt(placed);
  const href = rowHref(placed);
  const Icon = kindIcon(item.kind);
  const body = (
    <>
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{item.label}</span>
    </>
  );
  const cls =
    "inline-flex max-w-full items-center gap-1.5 rounded-md bg-foreground/[0.04] px-2 py-1 text-[12.5px] text-foreground/85 ring-1 ring-inset ring-foreground/10";
  return href ? (
    <>
      <a
        href={href}
        {...externalProps(href)}
        onClick={open.onOpen}
        className={`${cls} transition-colors hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
      >
        {body}
      </a>
      {open.offer}
    </>
  ) : (
    <span className={cls}>{body}</span>
  );
}

// ─── The controls, one per mode ─────────────────────────────────────────────

/**
 * The control for the ask's mode, with "Refuse…" in the row under its verb
 * (a secret draws it beside Give itself, a recommendation beside its lead).
 */
function Controls(props: ControlsProps) {
  const own = <ControlFor {...props} />;
  const inline =
    (props.control.mode === "provide" && props.control.kind === "secret") ||
    (props.control.mode === "choose" &&
      props.control.presentation === "recommendation");
  return inline || !props.refuse ? (
    own
  ) : (
    <div className="flex flex-col gap-3">
      {own}
      <div className="flex flex-wrap items-center gap-2">{props.refuse}</div>
    </div>
  );
}

function ControlFor(props: ControlsProps) {
  const rt = useT(REQUEST_CATALOGS);
  const { control } = props;
  switch (control.mode) {
    case "confirm":
      return <ConfirmControl {...props} answers={control.answers} />;
    case "choose":
      return <ChooseControl {...props} control={control} />;
    case "form":
      return <FormControl {...props} control={control} />;
    case "act":
      return (
        <div className="flex flex-col gap-3">
          <Section label={rt("ask.whatToDo")}>
            {control.url && (
              <a
                href={control.url}
                {...externalProps(control.url)}
                className="inline-flex items-start gap-1.5 break-all rounded-sm font-mono text-[12px] rq-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {control.url}
                <ArrowUpRight
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden
                />
              </a>
            )}
            {control.steps.length > 0 && (
              <ol className="ml-5 list-decimal space-y-1 text-[13px] leading-relaxed text-foreground/85">
                {control.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            )}
          </Section>
          <DidThisPair {...props} />
        </div>
      );
    case "provide":
      return <ProvideControl {...props} control={control} />;
    case "legacy":
      return <LegacyControl {...props} />;
  }
}

/** "I did this" · "Not mine" — an equal pair; neither is the default. */
function DidThisPair({
  busy,
  onAttest,
  attesting,
  onHandBack,
  handingBack,
}: ControlsProps) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <Button
        variant="bordered"
        className="min-h-10"
        startContent={<Check className="h-4 w-4" />}
        isLoading={attesting}
        isDisabled={busy}
        onPress={onAttest}
      >
        {ASK_COPY.didThis}
      </Button>
      <Button
        variant="bordered"
        className="min-h-10"
        startContent={<X className="h-4 w-4" />}
        isLoading={handingBack}
        isDisabled={busy}
        onPress={onHandBack}
      >
        {ASK_COPY.notMine}
      </Button>
    </div>
  );
}

function ConfirmControl({
  answers,
  busy,
  pending,
  onAnswer,
}: ControlsProps & { answers: AskCardAnswer[] }) {
  const rt = useT(REQUEST_CATALOGS);
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<boolean | null>(null);
  const press = (confirmed: boolean) => {
    setPicked(confirmed);
    onAnswer({ type: "confirm", confirmed, note });
  };
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className={`mb-2 ${SECTION_LABEL}`}>
        {rt("ask.yourAnswer")}
      </legend>
      {/* Above the pair, as on desktop and phone: a note rides with the
          answer it qualifies, so it is written before the tap sends it. */}
      <NoteField value={note} onChange={setNote} busy={busy} />
      <div className="grid grid-cols-2 gap-2">
        {answers.map((a) => {
          const yes = a.key === "yes";
          return (
            <div key={a.key} className="flex min-w-0 flex-col gap-1.5">
              <Button
                // The affirmative answer wears the positive tone; the agent's
                // pick is the solid one (founder, 2026-10-26).
                color={a.tone === "positive" ? "success" : "default"}
                variant={a.recommended ? "solid" : "flat"}
                className="min-h-10 transition-transform active:scale-[0.96]"
                startContent={
                  !(pending && picked === yes) &&
                  (a.icon === "check" ? (
                    <Check className="h-4 w-4" aria-hidden />
                  ) : (
                    <X className="h-4 w-4" aria-hidden />
                  ))
                }
                isLoading={pending && picked === yes}
                isDisabled={busy}
                onPress={() => press(yes)}
              >
                {a.label}
              </Button>
              {(a.recommended || a.description) && (
                <p className="flex flex-wrap items-center gap-1.5 px-0.5 text-[12px] leading-snug text-foreground/70">
                  {a.recommended && <RecommendedChip />}
                  {a.description && (
                    <span className="text-pretty">{a.description}</span>
                  )}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * The agent's pick, in the AI tone (`chipColor('ai')`, the console's one
 * reading of the membrane token) with the agent's glyph: the AI's view of the
 * answer, never a call to action in the action colour of its own.
 */
function RecommendedChip() {
  return (
    <Chip
      size="sm"
      variant="flat"
      color={chipColor("ai")}
      radius="sm"
      startContent={
        <Bot className="ml-0.5 h-3 w-3" strokeWidth={1.75} aria-hidden />
      }
    >
      {ASK_COPY.recommended}
    </Chip>
  );
}

/**
 * The optional note to the agent, collapsed behind ONE label until asked for.
 * Opened, the field is labelled with the noun, and no placeholder repeats it.
 */
function NoteField({
  value,
  onChange,
  busy,
}: {
  value: string;
  onChange: (v: string) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <div>
        <Button
          size="sm"
          variant="light"
          startContent={<StickyNote className="h-3.5 w-3.5" aria-hidden />}
          className="-ml-2 text-foreground/70"
          isDisabled={busy}
          onPress={() => setOpen(true)}
        >
          {ASK_COPY.addNote}
        </Button>
      </div>
    );
  }
  return (
    <Textarea
      size="sm"
      minRows={1}
      label={ASK_COPY.note}
      value={value}
      onValueChange={onChange}
      isDisabled={busy}
      autoFocus
    />
  );
}

/**
 * An option's caution: a warning glyph AND its words, so the mark never rests
 * on colour alone.
 */
function CautionMark({ text }: { text: string }) {
  return (
    <span
      data-ask-caution=""
      className={`inline-flex h-6 max-w-full items-center gap-1 rounded-full px-2 text-[11.5px] font-medium ring-1 ring-inset ${toneMarkClass("warning")}`}
    >
      <TriangleAlert
        className="h-3 w-3 shrink-0"
        strokeWidth={1.75}
        aria-hidden
      />
      <span className="truncate">{text}</span>
    </span>
  );
}

/**
 * Under an option's button: the recommended mark, its consequence, its
 * caution. `marked: false` where the filled button already IS the
 * recommendation (a recommendation's lead): no chip says it twice.
 */
function OptionFacts({
  option,
  marked = true,
}: {
  option: ChooseOptionView;
  marked?: boolean;
}) {
  const chip = marked && option.recommended;
  if (!chip && !option.description && !option.caution) {
    return null;
  }
  return (
    <p className="flex flex-wrap items-center gap-1.5 px-0.5 text-[12px] leading-snug text-foreground/70">
      {chip && <RecommendedChip />}
      {option.description && (
        <span className="text-pretty">{option.description}</span>
      )}
      {option.caution && <CautionMark text={option.caution} />}
    </p>
  );
}

function ChooseControl(
  props: ControlsProps & {
    control: Extract<AskControlView, { mode: "choose" }>;
  }
) {
  return props.control.presentation === "recommendation" ? (
    <RecommendationChoose {...props} />
  ) : (
    <ChooseList {...props} />
  );
}

/**
 * A choose drawn as ONE recommendation (`presentation: "recommendation"`): the
 * recommended option leads as the one filled button with "Not now…" beside
 * it on the same row, and its consequence and caution in one line under the
 * row; the filled button IS the recommendation, so no chip says it. Every
 * other option folds under one disclosure, each its own secondary action, and
 * the person's own words wait behind "Something else…", whose field opens
 * only when tapped (founder, 8 Dec 2026: no Note field, no Recommended row).
 * A native disclosure: keyboard-operable, and it opens without motion. Tab
 * order: the lead, Not now, Other options.
 */
function RecommendationChoose({
  control,
  busy,
  pending,
  onAnswer,
  refuse,
  focusLead,
}: ControlsProps & {
  control: Extract<AskControlView, { mode: "choose" }>;
}) {
  const rt = useT(REQUEST_CATALOGS);
  const [other, setOther] = useState("");
  const [writing, setWriting] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const lead = control.options.find((o) => o.key === control.initialKey);
  // `presentation` is only set with one recommended option; never guess one.
  if (!lead) {
    return (
      <div className="flex flex-col gap-3">
        <ChooseList
          control={control}
          busy={busy}
          pending={pending}
          onAnswer={onAnswer}
        />
        {refuse && (
          <div className="flex flex-wrap items-center gap-2">{refuse}</div>
        )}
      </div>
    );
  }
  const others = control.options.filter((o) => o !== lead);
  const folded = others.length + (control.allowOther ? 1 : 0);
  const send = (key: string) => {
    setPicked(key);
    onAnswer(
      key === OTHER_KEY
        ? { type: "choose", key, other }
        : { type: "choose", key }
    );
  };
  return (
    <div className="flex flex-col gap-3" data-ask-presentation="recommendation">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div data-ask-lead-row="" className="flex flex-wrap items-center gap-2">
          <Button
            color="primary"
            className={`h-auto max-w-full whitespace-normal py-2 text-left ${DECISION_VERB}`}
            startContent={
              !(pending && picked === lead.key) && (
                <Check className="h-4 w-4 shrink-0" aria-hidden />
              )
            }
            isLoading={pending && picked === lead.key}
            isDisabled={busy}
            onPress={() => send(lead.key)}
            autoFocus={focusLead}
            data-ask-lead=""
          >
            {lead.label}
          </Button>
          {refuse}
        </div>
        <OptionFacts option={lead} marked={false} />
      </div>
      {folded > 0 && (
        <details
          data-ask-fold=""
          className="group rounded-md ring-1 ring-inset ring-foreground/[0.08]"
        >
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
            <ChevronRight
              className="h-3.5 w-3.5 shrink-0 group-open:rotate-90"
              strokeWidth={1.75}
              aria-hidden
            />
            {ASK_COPY.otherOptions(folded)}
          </summary>
          <div className="flex flex-col gap-3 px-3 pb-3 pt-1">
            {others.map((o) => (
              <div key={o.key} className="flex min-w-0 flex-col gap-1.5">
                <div>
                  <Button
                    size="sm"
                    variant="bordered"
                    className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left"
                    isLoading={pending && picked === o.key}
                    isDisabled={busy}
                    onPress={() => send(o.key)}
                  >
                    {o.label}
                  </Button>
                </div>
                <OptionFacts option={o} />
              </div>
            ))}
            {control.allowOther &&
              (writing ? (
                <div data-ask-other="" className="flex flex-col gap-2">
                  <Textarea
                    size="sm"
                    minRows={1}
                    label={rt("ask.ownAnswer")}
                    value={other}
                    onValueChange={setOther}
                    isDisabled={busy}
                    autoFocus
                  />
                  <div>
                    <Button
                      size="sm"
                      variant="bordered"
                      className="min-h-8"
                      isLoading={pending && picked === OTHER_KEY}
                      isDisabled={busy || other.trim().length === 0}
                      onPress={() => send(OTHER_KEY)}
                    >
                      {rt("ask.messageSend")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div>
                  <Button
                    size="sm"
                    variant="light"
                    className="-ml-2 min-h-8 text-foreground/80"
                    isDisabled={busy}
                    onPress={() => setWriting(true)}
                    data-ask-other-door=""
                  >
                    {rt("ask.other")}
                  </Button>
                </div>
              ))}
          </div>
        </details>
      )}
    </div>
  );
}

function ChooseList({
  control,
  busy,
  pending,
  onAnswer,
}: Pick<ControlsProps, "busy" | "pending" | "onAnswer"> & {
  control: Extract<AskControlView, { mode: "choose" }>;
}) {
  const rt = useT(REQUEST_CATALOGS);
  const [key, setKey] = useState<string>(control.initialKey ?? "");
  const [other, setOther] = useState("");
  const [note, setNote] = useState("");
  const isOther = key === OTHER_KEY;
  const ready = key !== "" && (!isOther || other.trim().length > 0);
  return (
    <div className="flex flex-col gap-3">
      <RadioGroup
        label={rt("ask.chooseOne")}
        value={key}
        onValueChange={setKey}
        isDisabled={busy}
        classNames={{
          label: SECTION_LABEL,
          wrapper: "gap-2",
        }}
      >
        {control.options.map((o) => (
          <Radio
            key={o.key}
            value={o.key}
            description={o.description ?? undefined}
            classNames={RADIO_CARD}
          >
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-foreground">{o.label}</span>
              {o.recommended && <RecommendedChip />}
              {o.caution && <CautionMark text={o.caution} />}
            </span>
          </Radio>
        ))}
        {control.allowOther && (
          <Radio
            value={OTHER_KEY}
            description={rt("ask.otherHint")}
            classNames={RADIO_CARD}
          >
            <span className="text-[13px] text-foreground">
              {rt("ask.other")}
            </span>
          </Radio>
        )}
      </RadioGroup>
      {isOther ? (
        <Textarea
          size="sm"
          minRows={1}
          label={rt("ask.ownAnswer")}
          value={other}
          onValueChange={setOther}
          isDisabled={busy}
          autoFocus
        />
      ) : (
        key !== "" && (
          // Precision rides with the pick: the agent reads "A — <details>".
          <Textarea
            size="sm"
            minRows={1}
            label={rt("ask.addDetails")}
            value={note}
            onValueChange={setNote}
            isDisabled={busy}
          />
        )
      )}
      <div>
        <Button
          color="primary"
          className="min-h-10"
          startContent={<Check className="h-4 w-4" />}
          isLoading={pending}
          isDisabled={busy || !ready}
          onPress={() => onAnswer({ type: "choose", key, other, note })}
        >
          Send answer
        </Button>
      </div>
    </div>
  );
}

function FormControl({
  control,
  busy,
  pending,
  onAnswer,
}: ControlsProps & { control: Extract<AskControlView, { mode: "form" }> }) {
  const rt = useT(REQUEST_CATALOGS);
  const [draft, setDraft] = useState<FormDraft>(() =>
    initialFormDraft(control.fields)
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tried, setTried] = useState(false);
  // Once a send was tried, the hints follow the typing.
  useEffect(() => {
    if (tried) setErrors(formFieldErrors(control.fields, draft));
  }, [tried, draft, control.fields]);
  const set = (key: string, value: string | boolean) =>
    setDraft((prev) => ({ ...prev, [key]: value }));
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        setErrors(onAnswer({ type: "form", draft }) ?? {});
      }}
    >
      <div className={SECTION_LABEL}>
        {control.title ?? rt("ask.yourAnswer")}
      </div>
      {control.note && (
        <p className="text-[12.5px] text-foreground/75">{control.note}</p>
      )}
      {control.fields.map((f) => (
        <FieldInput
          key={f.key}
          field={f}
          value={draft[f.key]}
          error={errors[f.key]}
          disabled={busy}
          onChange={(v) => set(f.key, v)}
        />
      ))}
      <div>
        <Button
          type="submit"
          color="primary"
          className="min-h-10"
          isLoading={pending}
          isDisabled={busy}
        >
          Send answer
        </Button>
      </div>
    </form>
  );
}

function FieldInput({
  field,
  value,
  error,
  disabled,
  onChange,
}: {
  field: FormFieldView;
  value: string | boolean | undefined;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string | boolean) => void;
}) {
  const common = {
    label: field.label,
    description: field.help ?? undefined,
    isRequired: field.required,
    isInvalid: error !== undefined,
    errorMessage: error,
    isDisabled: disabled,
    size: "sm" as const,
  };
  switch (field.control) {
    case "switch":
      return (
        <Switch
          size="sm"
          isSelected={value === true}
          onValueChange={onChange}
          isDisabled={disabled}
        >
          <span className="text-[13px]">{field.label}</span>
        </Switch>
      );
    case "select":
      return (
        <Select
          {...common}
          selectedKeys={typeof value === "string" && value ? [value] : []}
          onSelectionChange={(keys) => {
            const v = Array.from(keys as Set<string>)[0];
            onChange(v ?? "");
          }}
        >
          {field.options.map((o) => (
            <SelectItem key={o}>{o}</SelectItem>
          ))}
        </Select>
      );
    case "textarea":
      return (
        <Textarea
          {...common}
          minRows={2}
          value={typeof value === "string" ? value : ""}
          onValueChange={onChange}
        />
      );
    case "number":
      return (
        <Input
          {...common}
          type="number"
          inputMode="decimal"
          min={field.min ?? undefined}
          max={field.max ?? undefined}
          value={typeof value === "string" ? value : ""}
          onValueChange={onChange}
        />
      );
    case "text":
      // A typed value (email, url, tel, date) keeps its native input; plain
      // text starts one line tall and grows, so a sentence wraps in view.
      return field.inputType === "text" ? (
        <Textarea
          {...common}
          minRows={1}
          value={typeof value === "string" ? value : ""}
          onValueChange={onChange}
        />
      ) : (
        <Input
          {...common}
          type={field.inputType}
          value={typeof value === "string" ? value : ""}
          onValueChange={onChange}
        />
      );
  }
}

/** No typed ask: the answer in words, or "I did this" / "Not mine". */
function LegacyControl(props: ControlsProps) {
  const rt = useT(REQUEST_CATALOGS);
  const { busy, pending, onAnswer } = props;
  const [text, setText] = useState("");
  return (
    <div className="flex flex-col gap-3">
      <Textarea
        label={rt("ask.yourAnswer")}
        placeholder={rt("ask.answerPlaceholder")}
        minRows={2}
        value={text}
        onValueChange={setText}
        isDisabled={busy}
      />
      <div>
        <Button
          color="primary"
          className="min-h-10"
          isLoading={pending}
          isDisabled={busy || text.trim().length === 0}
          onPress={() => onAnswer({ type: "text", text })}
        >
          Send answer
        </Button>
      </div>
      <p className="text-[12px] text-foreground/70">
        Or, if there is nothing to say:
      </p>
      <DidThisPair {...props} />
    </div>
  );
}

// ─── Provide: hand something over ───────────────────────────────────────────

/**
 * What the person can hand over, read from the pod (`provideOptions`), and
 * the control for its kind. The read is refused like the answer door: a
 * question that moved on or changed is said as such, never as an error.
 */
function ProvideControl(props: ProvideControlProps) {
  const rt = useT(REQUEST_CATALOGS);
  const { slot, onStale, onConnected } = props;
  const [wait, dispatch] = useReducer(connectReducer, CONNECT_IDLE);
  const options = trpc.focusSessions.provideOptions.useQuery(
    {
      sessionId: slot.sessionId,
      expectedLabel: slotRefOf(slot),
      askFingerprint: askFingerprint(slot.ask),
    },
    { retry: false, staleTime: 30_000 }
  );
  const sheet = useMemo(
    () => (options.data ? provideSheet(options.data) : null),
    [options.data]
  );
  const refusal = options.error
    ? classifyAskRefusal(options.error.message)
    : null;

  // A stale read: while a new connection was being made, the slot leaving
  // the person's list IS the pod answering it with that connection.
  const waiting = wait.phase === "waiting";
  const connectedService =
    sheet?.kind === "connection" ? sheet.serviceName : null;
  useEffect(() => {
    const err = options.error;
    if (!err || redirectToLoginIfUnauthorized(err)) return;
    const kind = classifyAskRefusal(err.message).kind;
    if (kind === "failed") return;
    dispatch({ type: "cancel" });
    if (kind === "moved_on" && waiting && connectedService) {
      onConnected(connectedService);
    } else {
      onStale(err);
    }
    // Once per refused read; the wait and sheet are read as they were then.
  }, [options.error]);

  // A secret draws Refuse beside Give; until its sheet is read, under this.
  const ownRefuse = props.control.kind === "secret" ? props.refuse : null;
  if (options.isLoading) {
    return (
      <div className="flex flex-col gap-3">
        <div aria-busy="true" aria-label={rt("ask.provideLoading")}>
          <ResourceRowSkeleton count={2} />
        </div>
        {ownRefuse && <InDecisionBar>{ownRefuse}</InDecisionBar>}
      </div>
    );
  }
  if (!sheet) {
    if (refusal?.kind !== "failed")
      return ownRefuse ? <InDecisionBar>{ownRefuse}</InDecisionBar> : null;
    return (
      <div className="flex flex-col items-start gap-2">
        {ownRefuse && <InDecisionBar>{ownRefuse}</InDecisionBar>}
        <ErrorNote
          message={
            readableError(options.error?.message) ?? rt("ask.provideUnreadable")
          }
          detail={options.error?.message}
        />
        <Button size="sm" variant="flat" onPress={() => void options.refetch()}>
          {rt("story.retry")}
        </Button>
      </div>
    );
  }
  switch (sheet.kind) {
    case "secret":
      return <SecretProvide {...props} sheet={sheet} />;
    case "connection":
      return (
        <ConnectionProvide
          {...props}
          sheet={sheet}
          wait={wait}
          dispatch={dispatch}
          refetch={async () => {
            const r = await options.refetch();
            return !r.error && r.data?.kind === "connection"
              ? r.data.connection.rows.map((row) => row.id)
              : null;
          }}
        />
      );
    case "file":
      return <FileProvide {...props} sheet={sheet} />;
  }
}

/**
 * An account already connected (several → the person confirms which,
 * nothing pre-picked; a signed-out one can't be picked), or a new one. A new one opens the service's sign-in
 * in a new tab, started with `answerFor`, and waits: the pod answers the
 * slot itself when the connection appears.
 */
function ConnectionProvide({
  slot,
  sheet,
  busy,
  pending,
  onProvide,
  onStale,
  onFailure,
  wait,
  dispatch,
  refetch,
}: ProvideControlProps & {
  sheet: ConnectionSheet;
  wait: ConnectWait;
  dispatch: Dispatch<ConnectEvent>;
  /** Re-read the options; the connection ids, or null when the read failed. */
  refetch: () => Promise<string[] | null>;
}) {
  const rt = useT(REQUEST_CATALOGS);
  const [id, setId] = useState(sheet.initialId ?? "");
  const utils = trpc.useUtils();
  const start = trpc.connectors.session.useMutation();
  const service = sheet.serviceName;

  // The wait: ask the pod to look for the new connection (the post-sign-in
  // refetch — it is what notices it), then re-read the slot. One tick at a
  // time, however slow the pod is.
  const waiting = wait.phase === "waiting";
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await utils.connectors.connections
        .fetch(undefined, { staleTime: 0 })
        .catch(() => undefined);
      const rowIds = stopped ? null : await refetch();
      if (stopped) return;
      if (rowIds) dispatch({ type: "tick", now: Date.now(), rowIds });
      timer = setTimeout(() => void tick(), CONNECT_POLL_MS);
    };
    timer = setTimeout(() => void tick(), CONNECT_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // `refetch` and `utils` are stable for the life of the wait.
  }, [waiting]);

  function connect() {
    if (!sheet.connectProviderId) return;
    onFailure(null);
    // Opened NOW, inside the press, so the browser lets it through; it is
    // pointed at the sign-in once the pod hands the link over.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    const baseline = sheet.choices.map((c) => c.id);
    dispatch({ type: "start" });
    start.mutate(
      connectSessionCall({
        providerId: sheet.connectProviderId,
        sessionId: slot.sessionId,
        expectedLabel: slotRefOf(slot),
        askFingerprint: askFingerprint(slot.ask),
      }),
      {
        onSuccess: (data) => {
          const link = safeConnectLink(data.connectLink);
          if (!link) {
            tab?.close();
            dispatch({ type: "start_failed" });
            onFailure(
              `Couldn't open the ${service} sign-in. Try again, or connect it in the app.`
            );
            return;
          }
          if (tab && !tab.closed) tab.location.href = link;
          dispatch({
            type: "started",
            now: Date.now(),
            link,
            blocked: !tab || tab.closed,
            baseline,
          });
        },
        onError: (err) => {
          tab?.close();
          dispatch({ type: "start_failed" });
          onStale(err);
        },
      }
    );
  }

  if (wait.phase === "waiting") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10"
      >
        <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          <Spinner size="sm" aria-hidden />
          {waitingWords(service)}
        </p>
        <p className="text-[12.5px] leading-relaxed text-foreground/75">
          {ASK_COPY.provideWaitingForConnection(service)}
        </p>
        {wait.blocked && (
          <a
            href={wait.link}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 self-start rounded-sm text-[13px] rq-ink underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            Open the {service} sign-in
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </a>
        )}
        <div>
          <Button
            size="sm"
            variant="flat"
            onPress={() => dispatch({ type: "cancel" })}
          >
            Stop waiting
          </Button>
        </div>
      </div>
    );
  }

  const note =
    wait.phase === "idle" ? connectNoteWords(wait.note, service) : null;
  const has = sheet.choices.length > 0;
  const starting = wait.phase === "starting";
  return (
    <div className="flex flex-col gap-3">
      {note && <Alert color="default" variant="flat" title={note} />}
      {has && (
        <>
          <RadioGroup
            label={
              sheet.confirmAccount
                ? ASK_COPY.provideWhichAccount
                : ASK_COPY.provideUseExisting
            }
            value={id}
            onValueChange={setId}
            isDisabled={busy || starting}
            classNames={{ label: SECTION_LABEL, wrapper: "gap-2" }}
          >
            {sheet.choices.map((c) => (
              <Radio
                key={c.id}
                value={c.id}
                description={c.detail ?? undefined}
                isDisabled={!c.usable}
                classNames={RADIO_CARD}
              >
                <span className="break-all text-[13px] text-foreground">
                  {c.label}
                </span>
              </Radio>
            ))}
          </RadioGroup>
          <div>
            <Button
              color="primary"
              className="min-h-10"
              startContent={<Check className="h-4 w-4" />}
              isLoading={pending}
              isDisabled={busy || starting || !id}
              onPress={() =>
                onProvide({ kind: "connection", connectionId: id })
              }
            >
              {rt("ask.useAccount")}
            </Button>
          </div>
        </>
      )}
      {sheet.connectProviderId ? (
        <div className={has ? "border-t border-foreground/[0.06] pt-3" : ""}>
          <Button
            color={has ? "default" : "primary"}
            variant={has ? "bordered" : "solid"}
            // A long service name wraps instead of overflowing at 360px.
            className="h-auto min-h-10 max-w-full whitespace-normal py-2"
            startContent={<Plug className="h-4 w-4" aria-hidden />}
            isLoading={starting}
            isDisabled={busy}
            onPress={connect}
          >
            {has
              ? `Connect another ${service} account`
              : ASK_COPY.provideConnect(service)}
          </Button>
        </div>
      ) : (
        sheet.unavailable && (
          <p className="text-[12.5px] leading-relaxed text-foreground/75">
            {sheet.unavailable}
          </p>
        )
      )}
    </div>
  );
}

/** Upload into the space the pod named; its refusal, plainly. */
function FileProvide({
  slot,
  sheet,
  busy,
  pending,
  onProvide,
}: ProvideControlProps & { sheet: FileSheet }) {
  const rt = useT(REQUEST_CATALOGS);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const landing = sheet.landing;

  if (!landing.ok) {
    return (
      <div className="flex flex-col gap-2">
        <Alert color="warning" variant="flat" title={rt("ask.fileNowhere")}>
          {landing.message}
        </Alert>
        <OpenInAppLink sessionId={slot.sessionId} />
      </div>
    );
  }

  async function send() {
    if (!file || !landing.ok) return;
    setUploading(true);
    setProblem(null);
    const result = await uploadProvidedFile({
      podUrl: POD_URL,
      file,
      landing,
    });
    setUploading(false);
    if (!result.ok) {
      if (result.status === 401) redirectToLogin();
      setProblem(result.message);
      return;
    }
    onProvide(
      { kind: "file", fileId: result.fileId },
      { keptIfRefused: landing.keptIfRefused }
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <div className={SECTION_LABEL}>{ASK_COPY.provideUpload}</div>
        <p className="text-[12.5px] text-foreground/75">{landing.landsIn}</p>
      </div>
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        accept={provideAcceptAttribute(sheet.accept)}
        onChange={(e) => {
          const picked = e.target.files?.[0] ?? null;
          setFile(picked);
          setProblem(picked ? fileProblem(picked, sheet.accept) : null);
          e.target.value = "";
        }}
      />
      {file ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg px-3 py-2.5 ring-1 ring-inset ring-foreground/10">
          <FileUp className="h-4 w-4 shrink-0 text-foreground/65" aria-hidden />
          <span className="min-w-0 flex-1 break-all text-[13px] text-foreground">
            {file.name}
            <span className="text-foreground/70">
              {" "}
              · {humanizeBytes(file.size)}
            </span>
          </span>
          <Button
            size="sm"
            variant="light"
            isDisabled={busy || uploading}
            onPress={() => input.current?.click()}
          >
            Change
          </Button>
        </div>
      ) : (
        <div>
          <Button
            variant="bordered"
            className="min-h-10"
            startContent={<FileUp className="h-4 w-4" aria-hidden />}
            isDisabled={busy}
            onPress={() => input.current?.click()}
          >
            {rt("ask.chooseFile")}
          </Button>
        </div>
      )}
      {problem && (
        <p role="alert" className="text-[12.5px] text-danger">
          {problem}
        </p>
      )}
      {file && (
        <div>
          <Button
            color="primary"
            className="min-h-10"
            startContent={<Check className="h-4 w-4" />}
            isLoading={uploading || pending}
            isDisabled={busy || uploading || problem !== null}
            onPress={() => void send()}
          >
            {rt("ask.uploadSend")}
          </Button>
        </div>
      )}
    </div>
  );
}
