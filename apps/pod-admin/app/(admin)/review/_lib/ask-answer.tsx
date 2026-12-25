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
 *   a secret asked with no purpose   → `askAboutSlot` ("Ask what for"),
 *                                      then the session room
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
  createContext,
  useContext,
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
  type AskNextTimeView,
  type AskSettleKind,
} from "@synap-core/types/ask";
import { trpc } from "../../../../lib/trpc";
import { podUrl } from "../../../../lib/pod-address";
import {
  redirectToLogin,
  redirectToLoginIfUnauthorized,
} from "../../../../lib/auth-redirect";
import { humanizeBytes, readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";
import { openIn, type Exit } from "../../../../lib/open-in";
import {
  ExitLink,
  PRIMARY_CLASS,
  externalProps,
} from "../../../../lib/exit-link";
import { AgentMark } from "../../../_lib/object/provenance-chips";
import { BesideFirstLink } from "../../../_lib/beside/beside-door";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { toneMarkClass, toneTextClass } from "../../../_lib/tone";
import { chipColor } from "../../../apps/_lib/app-view";
import { CopyButton } from "../../../_lib/copy-button";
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
  waitingWords,
  type ConnectEvent,
  type ConnectWait,
} from "./provide-connect";
import { useStartSignIn } from "../../../_lib/connect/provider-connect";
import { AskContext } from "./ask-context";
import {
  RADIO_CARD,
  SECTION_LABEL,
  type ControlsProps,
  type DoorError,
  type ProvideControlProps,
} from "./ask-kit";
import { OwnWords } from "./own-words";
import { SecretFacts, SecretProvide, secretHasFacts } from "./secret-provide";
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
import type { SecretSheet } from "./provide-options";
import { ResourceRowError } from "../../components/resource-row";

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
   * Draw the door to the asker's conversation ("Open the conversation": under
   * More about this request when the fold holds more, else a plain link in
   * its place). Off where the card sits inside a document.
   * Default on.
   */
  showTalk?: boolean;
  /**
   * The session's room (its channel id), where the page knows it: the
   * conversation door then opens the room BESIDE the page first, else its
   * page (`BesideFirstLink`; founder, 18 Dec 2026: on a session page a room
   * opens in the side panel, full screen on request). Absent: the door leads
   * to the asker's session, whose page holds the room (none on that
   * session's own page, `sessionDoor` off).
   */
  roomId?: string | null;
  /**
   * The request's story (Review's detail): the ask is drawn inside it, its
   * asker in the story's head. Absent (a session's own page): the ask alone.
   */
  story?: { story: RequestStory | null; read: StoryRead };
  /** The host's pin for the decision bar (the story's footer). */
  barClassName?: string;
  /**
   * Its answer is the page's ONE filled button. Off for every question after
   * the first on a page that lists several (a session's Needs you): their
   * answers are drawn flat (review 8a3cf0d7: three "Send answer" filled at
   * rest). Default on.
   */
  lead?: boolean;
}

/** Is this card's answer the page's one filled button (`AskAnswerProps.lead`)? */
const AskLead = createContext(true);

/** The answer's emphasis: solid on the lead card, flat on the others. */
function useAnswerVariant(): "solid" | "flat" {
  return useContext(AskLead) ? "solid" : "flat";
}

/**
 * Is there anything to fold behind "More about this request"? ONE answer, for
 * both layouts, over the facts the fold's children draw from: what the agent
 * looked at, what it declared for a secret. The conversation door alone is no
 * reason for a fold: it is then drawn as a plain link where the fold was.
 * An empty fold is never drawn.
 */
export function askHasDepth(facts: {
  lookedAt: number;
  secret: SecretSheet | null;
}): boolean {
  return facts.lookedAt > 0 || secretHasFacts(facts.secret);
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

export function AskAnswer({ lead = true, ...props }: AskAnswerProps) {
  return (
    <AskLead.Provider value={lead}>
      <AskAnswerCard {...props} />
    </AskLead.Provider>
  );
}

function AskAnswerCard({
  slot,
  live,
  onSettled,
  onClose,
  sessionDoor = true,
  showHeading = true,
  showContext = true,
  quietReceipt = false,
  showTalk = true,
  roomId = null,
  story,
  barClassName = "",
}: Omit<AskAnswerProps, "lead">) {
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
  // The sheet closed without refusing: its trigger takes the focus back.
  const [backFromSheet, setBackFromSheet] = useState(false);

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

  // The asker's session, where its page shows the room. On that session's
  // own page (`sessionDoor` off) no door leads back to the page the reader is
  // on (review 8a3cf0d7): the room's own door (`roomId`) or none.
  const sessionExit = sessionDoor
    ? openIn({ kind: "object", objectKind: "session", id: seen.sessionId })
    : null;

  // One word for the way out: "Not now…" wherever the reason sheet opens,
  // "Refuse…" only for a secret. On an answer's row it is quiet, and the
  // decision bar keeps no verb for that mode.
  const notNowOnAnswerRow = answersBesideNotNow(view.control);
  const refuseTrigger = (
    <RefuseTrigger
      kind={isSecret ? "secret" : "ask"}
      label={isSecret ? undefined : ASK_COPY.notNow}
      tone={notNowOnAnswerRow ? "quiet" : "refuse"}
      className="shrink-0"
      isDisabled={busy || staleness === "changed"}
      autoFocus={backFromSheet}
      onPress={() => setRefusing(true)}
    />
  );
  /** What turning the ask down does: said in the Refuse sheet only. */
  const consequence =
    staleness !== "gone" && !handedOver ? rt("ask.refuseConsequence") : null;
  const handedOverBlock = handedOver ? (
    <SecretHandedOver
      slot={slotCall(seen)}
      onDone={() => onSettled("answered")}
    />
  ) : null;
  // The head: the question, who asked and how old it is, then the why.
  const headBlock = (
    <div className="flex flex-col gap-2">
      {showHeading && (
        <h3 className="text-balance font-heading text-[17px] font-medium leading-snug text-foreground">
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
              // Every ask but a secret is turned down with "Not now…".
              deferral={!isSecret}
              onRefuse={(reason) => {
                const built = answerCall(seen, { type: "declined", reason });
                if (!built.ok) {
                  setFailure(built.message);
                  return;
                }
                send(built.call);
              }}
              onCancel={() => {
                setBackFromSheet(true);
                setRefusing(false);
              }}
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
              // A confirm, a choose or a form keeps "Not now…" on its
              // answer's row in both.
              refuse={
                story && !isSecret && !notNowOnAnswerRow
                  ? undefined
                  : refuseTrigger
              }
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
              onAskAbout={(note) => {
                setFailure(null);
                askAbout.mutate({ ...slotCall(seen), note });
              }}
              askingAbout={askAbout.isPending}
              askSentAt={askAbout.isSuccess ? askAbout.submittedAt : 0}
            />
          )}
        </>
      )}
    </>
  );
  // The asker's conversation is its session's room: its door sits under
  // More. Once "Ask what for" has gone there, the receipt says so in plain
  // view, with the door; its live region is mounted from the start.
  const conversationLink = (
    <ConversationDoor
      roomId={roomId}
      sessionExit={sessionExit}
      label={rt("ask.openConversation")}
    />
  );
  const conversationDoor =
    showTalk && (roomId || sessionExit) ? (
      <div data-ask-conversation="">{conversationLink}</div>
    ) : null;
  const askedReceipt = (
    <div role="status" className="empty:hidden">
      {asked && (
        <div className="flex flex-col gap-1">
          <p className="text-[13px] text-foreground/80">
            {rt("ask.messageSent")}
          </p>
          {(roomId || sessionExit) && conversationLink}
        </div>
      )}
    </div>
  );
  // ONE fold for depth, in both layouts, drawn only when it holds more than
  // the conversation door; the door alone stands in its place, plain.
  const depthBlock = askHasDepth({
    lookedAt: view.lookedAt.length,
    secret: secretSheet,
  }) ? (
    <StoryDepth>
      {lookedAtBlock}
      {secretSheet && <SecretFacts sheet={secretSheet} />}
      {conversationDoor}
    </StoryDepth>
  ) : (
    conversationDoor
  );

  if (story) {
    // The ask as ONE story (option B), in the frame a proposal uses too: who
    // asked and for what in the head (with the ask's age and what silence
    // does), the question's answer in Now, what it unblocks in Next, the
    // decision bar as the story's footer; what the agent looked at, what it
    // declared for a secret and the conversation behind More.
    // The bar's verbs: Refuse, beside the control's own verb when it has
    // state to keep (a secret's Give lands here through `InDecisionBar`).
    // Nothing while the Refuse sheet is open or nothing is left to decide,
    // and nothing for a confirm, a choose or a form, whose "Not now…" sits on
    // its answer's row: then the bar is not drawn at all.
    const barVerbs =
      !refusing &&
      !isSecret &&
      !notNowOnAnswerRow &&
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
            depth={depthBlock}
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
  // the same fold as Review's story.
  return (
    <div className="flex flex-col gap-4 pb-4">
      {headBlock}
      {handedOverBlock ?? decisionBlock}
      {askedReceipt}
      {depthBlock}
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
      {asker.kind === "agent" && <AgentMark name={asker.name} />}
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

/** A mark that opens its door. */
function ExitMark({ exit, children }: { exit: Exit; children: ReactNode }) {
  const href = exit.href;
  return (
    <a
      href={href}
      {...externalProps(href)}
      className="inline-flex min-w-0 items-center gap-1 rounded-sm text-foreground/80 underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {children}
    </a>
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

/** One thing the agent read, as a door to its page. */
function LookedAtChip({ item }: { item: LookedAtItem }) {
  const href = openIn({
    kind: "object",
    objectKind: item.kind,
    id: item.id,
  }).href;
  const Icon = kindIcon(item.kind);
  return (
    <a
      href={href}
      {...externalProps(href)}
      className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-foreground/[0.04] px-2 py-1 text-[12.5px] text-foreground/85 ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{item.label}</span>
    </a>
  );
}

// ─── The controls, one per mode ─────────────────────────────────────────────

/**
 * The modes whose answer row also holds "Not now…": a confirm, a choose (one
 * recommendation or a list) and a form (finding 612c9b87: the request card in
 * about 7 rows). An act, a provide and an untyped ask keep the way out in its
 * own row, or in the decision bar; a secret draws it beside Give.
 */
function answersBesideNotNow(control: AskControlView): boolean {
  return (
    control.mode === "confirm" ||
    control.mode === "choose" ||
    control.mode === "form"
  );
}

/**
 * The control for the ask's mode, with "Refuse…" in the row under its verb,
 * or on the answer's own row where the control draws it (a secret beside
 * Give, a confirm, a choose and a form beside their answer).
 */
function Controls(props: ControlsProps) {
  const own = <ControlFor {...props} />;
  const inline =
    (props.control.mode === "provide" && props.control.kind === "secret") ||
    answersBesideNotNow(props.control);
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
          {control.nextTime && <NextTime next={control.nextTime} />}
        </div>
      );
    case "provide":
      return <ProvideControl {...props} control={control} />;
    case "legacy":
      return <LegacyControl {...props} />;
  }
}

/**
 * How the pod could do it without the person next time: one quiet line, and,
 * when the agent already filed that change, the door to its request page
 * (where it is approved; nothing is approved from here).
 */
function NextTime({ next }: { next: AskNextTimeView }) {
  return (
    <div data-ask-next-time="" className="flex flex-col items-start">
      <p className="type-meta text-foreground/70">{next.line}</p>
      {next.door && (
        <a
          href={
            openIn({
              kind: "object",
              objectKind: "proposal",
              id: next.door.proposalId,
            }).href
          }
          className="inline-flex min-h-10 items-center gap-1 rounded-sm type-meta text-foreground/80 underline underline-offset-2 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {next.door.action.label}
        </a>
      )}
    </div>
  );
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

/**
 * Yes / No and "Not now…" on one row; what each answer does, one line each,
 * under it. The agent's pick is the solid button. A confirm takes only yes or
 * no, so "Something else…" is the person's message to the AI in the session
 * room ("Yes, but only on staging"): the request stays open, and the AI
 * revises its question or answers there.
 */
function ConfirmControl({
  answers,
  busy,
  pending,
  onAnswer,
  refuse,
  onAskAbout,
  askingAbout,
  askSentAt,
}: ControlsProps & { answers: AskCardAnswer[] }) {
  const answerVariant = useAnswerVariant();
  const rt = useT(REQUEST_CATALOGS);
  const [picked, setPicked] = useState<boolean | null>(null);
  const press = (confirmed: boolean) => {
    setPicked(confirmed);
    onAnswer({ type: "confirm", confirmed });
  };
  const facts = answers.filter((a) => a.description);
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="sr-only">{rt("ask.yourAnswer")}</legend>
      <div data-ask-answer-row="" className="flex flex-wrap items-center gap-2">
        {answers.map((a) => {
          const yes = a.key === "yes";
          return (
            <Button
              key={a.key}
              // The affirmative answer wears the positive tone; the agent's
              // pick is the solid one (founder, 2026-10-26).
              color={a.tone === "positive" ? "success" : "default"}
              variant={a.recommended ? answerVariant : "flat"}
              className={`transition-transform active:scale-[0.96] ${DECISION_VERB}`}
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
          );
        })}
        {refuse}
      </div>
      {facts.length > 0 && (
        <ul className="flex flex-col gap-0.5 px-0.5 text-[12px] leading-snug text-foreground/70">
          {facts.map((a) => (
            <li key={a.key} className="text-pretty">
              <span className="font-medium text-foreground/80">{a.label}</span>{" "}
              {a.description}
            </li>
          ))}
        </ul>
      )}
      {onAskAbout && (
        <OwnWords
          // A sent message clears the field and folds it back.
          key={askSentAt ?? 0}
          busy={busy}
          pending={askingAbout}
          onSend={onAskAbout}
        />
      )}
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

/** What sending also does: the person's own check this choice confirms. */
function AlsoConfirms({ slot }: { slot: AskSlot }) {
  const rt = useT(REQUEST_CATALOGS);
  if (!slot.confirmsCheck) return null;
  return (
    <p className="text-[12.5px] text-foreground/70">
      {rt("ask.alsoConfirms", { check: slot.confirmsCheck.statement })}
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
 * A choose drawn as ONE recommendation: the filled lead (the pick) with "Not
 * now…" on its row, its consequence under it, every other option and the
 * person's own words folded under Other options (a native disclosure).
 */
function RecommendationChoose({
  slot,
  control,
  busy,
  pending,
  onAnswer,
  refuse,
}: ControlsProps & {
  control: Extract<AskControlView, { mode: "choose" }>;
}) {
  const answerVariant = useAnswerVariant();
  const [picked, setPicked] = useState<string | null>(null);
  const lead = control.options.find((o) => o.key === control.initialKey);
  // `presentation` is only set with one recommended option; never guess one.
  if (!lead) {
    return (
      <ChooseList
        slot={slot}
        control={control}
        busy={busy}
        pending={pending}
        onAnswer={onAnswer}
        refuse={refuse}
      />
    );
  }
  const others = control.options.filter((o) => o !== lead);
  const folded = others.length + (control.allowOther ? 1 : 0);
  const send = (key: string, other?: string) => {
    setPicked(key);
    onAnswer(
      key === OTHER_KEY
        ? { type: "choose", key, other }
        : { type: "choose", key }
    );
  };
  return (
    <div className="flex flex-col gap-3" data-ask-presentation="recommendation">
      {/* One tap answers here, so it stands above the answers. */}
      <AlsoConfirms slot={slot} />
      <div className="flex min-w-0 flex-col gap-1.5">
        {/* A phone keeps the pair on one row: the lead takes the room and
            wraps its words inside the button; Not now keeps its size. */}
        <div
          data-ask-lead-row=""
          className="flex flex-nowrap items-stretch gap-2 sm:flex-wrap sm:items-center"
        >
          <Button
            color="primary"
            variant={answerVariant}
            className={`h-auto min-w-0 flex-1 whitespace-normal py-2 text-left sm:flex-none ${DECISION_VERB}`}
            startContent={
              !(pending && picked === lead.key) && (
                <Check className="h-4 w-4 shrink-0" aria-hidden />
              )
            }
            isLoading={pending && picked === lead.key}
            isDisabled={busy}
            onPress={() => send(lead.key)}
            data-ask-lead=""
          >
            {lead.label}
          </Button>
          {refuse}
        </div>
        <OptionFacts option={lead} marked={false} />
      </div>
      {folded > 0 && (
        <details data-ask-fold="" className="group">
          {/* The same look as More about this request: one "open more". */}
          <summary className="-ml-2 flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 rounded-medium px-2 text-small text-foreground/80 transition-colors hover:bg-default/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
            <ChevronRight
              className="h-3.5 w-3.5 shrink-0 group-open:rotate-90"
              aria-hidden
            />
            {ASK_COPY.otherOptions(folded)}
          </summary>
          <div className="flex flex-col gap-3 pb-1 pt-2">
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
            {control.allowOther && (
              <OwnWords
                busy={busy}
                pending={pending && picked === OTHER_KEY}
                onSend={(words) => send(OTHER_KEY, words)}
              />
            )}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * A choose as a list: pick one (or "Something else…" in the person's own
 * words), then Send answer with "Not now…" on its row.
 */
function ChooseList({
  slot,
  control,
  busy,
  pending,
  onAnswer,
  refuse,
}: Pick<ControlsProps, "slot" | "busy" | "pending" | "onAnswer" | "refuse"> & {
  control: Extract<AskControlView, { mode: "choose" }>;
}) {
  const answerVariant = useAnswerVariant();
  const rt = useT(REQUEST_CATALOGS);
  const [key, setKey] = useState<string>(control.initialKey ?? "");
  const [other, setOther] = useState("");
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
      {isOther && (
        <Textarea
          size="sm"
          minRows={1}
          label={rt("ask.ownAnswer")}
          value={other}
          onValueChange={setOther}
          isDisabled={busy}
          autoFocus
        />
      )}
      {/* Their own words confirm nothing. */}
      {key !== "" && !isOther && <AlsoConfirms slot={slot} />}
      <div data-ask-answer-row="" className="flex flex-wrap items-center gap-2">
        <Button
          color="primary"
          variant={answerVariant}
          className={DECISION_VERB}
          startContent={<Check className="h-4 w-4" />}
          isLoading={pending}
          isDisabled={busy || !ready}
          onPress={() => onAnswer({ type: "choose", key, other })}
        >
          {rt("ask.sendAnswer")}
        </Button>
        {refuse}
      </div>
    </div>
  );
}

function FormControl({
  control,
  busy,
  pending,
  onAnswer,
  refuse,
}: ControlsProps & { control: Extract<AskControlView, { mode: "form" }> }) {
  const answerVariant = useAnswerVariant();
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
      <div className={SECTION_LABEL}>{rt("ask.yourAnswer")}</div>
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
      <div data-ask-answer-row="" className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          color="primary"
          variant={answerVariant}
          className={DECISION_VERB}
          isLoading={pending}
          isDisabled={busy}
        >
          {rt("ask.sendAnswer")}
        </Button>
        {refuse}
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
  const answerVariant = useAnswerVariant();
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
          variant={answerVariant}
          className="min-h-10"
          isLoading={pending}
          isDisabled={busy || text.trim().length === 0}
          onPress={() => onAnswer({ type: "text", text })}
        >
          {rt("ask.sendAnswer")}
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
        <ResourceRowError
          message={
            readableError(options.error?.message) ?? rt("ask.provideUnreadable")
          }
          hint={
            options.error ? (
              <CopyButton
                // raw-detail: copied on request only, never drawn
                text={options.error.message}
                label="Copy details"
                variant="light"
                ariaLabel="Copy the technical details of this error"
              />
            ) : null
          }
          onRetry={() => void options.refetch()}
        />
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
  const answerVariant = useAnswerVariant();
  const rt = useT(REQUEST_CATALOGS);
  const [id, setId] = useState(sheet.initialId ?? "");
  const utils = trpc.useUtils();
  const signIn = useStartSignIn();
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
    const baseline = sheet.choices.map((c) => c.id);
    dispatch({ type: "start" });
    // The ONE web start (`useStartSignIn`): the tab opened inside this press,
    // the session started to answer this ask (`answerFor`).
    signIn.start(
      {
        providerId: sheet.connectProviderId,
        answerFor: connectSessionCall({
          providerId: sheet.connectProviderId,
          sessionId: slot.sessionId,
          expectedLabel: slotRefOf(slot),
          askFingerprint: askFingerprint(slot.ask),
        }).answerFor,
      },
      {
        opened: ({ link, blocked }) =>
          dispatch({
            type: "started",
            now: Date.now(),
            link,
            blocked,
            baseline,
          }),
        noLink: () => {
          dispatch({ type: "start_failed" });
          onFailure(rt("ask.signInUnopened", { service }));
        },
        refused: (err) => {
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
            {rt("ask.signInOpen", { service })}
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </a>
        )}
        <div>
          <Button
            size="sm"
            variant="flat"
            onPress={() => dispatch({ type: "cancel" })}
          >
            {rt("ask.stopWaiting")}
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
              variant={answerVariant}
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
            variant={has ? "bordered" : answerVariant}
            // A long service name wraps instead of overflowing at 360px.
            className="h-auto min-h-10 max-w-full whitespace-normal py-2"
            startContent={<Plug className="h-4 w-4" aria-hidden />}
            isLoading={starting}
            isDisabled={busy}
            onPress={connect}
          >
            {has
              ? rt("ask.connectAnother", { service })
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
  sheet,
  busy,
  pending,
  onProvide,
}: ProvideControlProps & { sheet: FileSheet }) {
  const answerVariant = useAnswerVariant();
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
      </div>
    );
  }

  async function send() {
    if (!file || !landing.ok) return;
    setUploading(true);
    setProblem(null);
    const result = await uploadProvidedFile({
      podUrl: podUrl(),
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
            variant={answerVariant}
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

/**
 * The door to the asker's conversation. With the room known (`roomId`): the
 * room, beside the page on a plain click, its page otherwise (a modified
 * click, beside switched off, a narrow window, no beside host). Without it:
 * the asker's session page.
 */
export function ConversationDoor({
  roomId,
  sessionExit,
  label,
}: {
  roomId: string | null;
  sessionExit: Exit | null;
  label: string;
}) {
  if (!roomId) {
    return sessionExit ? <ExitLink exit={sessionExit} label={label} /> : null;
  }
  return (
    <BesideFirstLink
      kind="channel"
      id={roomId}
      href={openIn({ kind: "object", objectKind: "channel", id: roomId }).href}
      className={PRIMARY_CLASS}
    >
      {label}
    </BesideFirstLink>
  );
}
