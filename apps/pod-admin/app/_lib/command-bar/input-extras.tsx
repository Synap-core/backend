"use client";

/**
 * What the pod's ONE input carries beside its words, for BOTH placements
 * (Home's pill, the ⌘K bar): a file attached ("+") and dictation (the
 * microphone). The rules are `attach-model.ts` and `voice-model.ts`; this
 * file holds the file, records, asks the pod and draws the controls.
 *
 * None of these controls is filled: the send button stays the one filled
 * control. Each is icon-only, so each is named twice: its `aria-label`, and
 * the same words in a tooltip (rule ui-composition §10; `ICON_TIP`). The
 * microphone is not drawn until the pod says it can write down a recording
 * (`useVoiceDoor`); when it says it cannot, the setup door is drawn in its
 * place (`voice-setup.tsx`).
 */

import { Button, Spinner, Tooltip } from "@heroui/react";
import { Mic, Paperclip, Plus, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import { podUrl } from "../../../lib/pod-address";
import { attachmentProblem, type Words } from "./attach-model";
import { ICON_TIP } from "./command-bar-model";
import { COMMAND_BAR_CATALOGS } from "./copy";
import {
  recordingFileName,
  recordingProblem,
  recordingRefusal,
  transcribeRefusal,
  transcriptOf,
} from "./voice-model";
import { useVoiceDoor } from "./voice-door";
import { VoiceSetupPopover } from "./voice-setup";

// ─── Attach ─────────────────────────────────────────────────────────────────

export function useAttachment(
  /** Why a picked file can't ride here; null = it can. */
  problemOf: (file: File) => Words | null = attachmentProblem
) {
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<Words | null>(null);
  return {
    file,
    problem,
    /** A picked file rides only if it can: a refused one is said, not held. */
    pick(picked: File | null) {
      if (!picked) return;
      const why = problemOf(picked);
      setProblem(why);
      if (!why) setFile(picked);
    },
    clear() {
      setFile(null);
      setProblem(null);
    },
    /** New words: what was said about a refused pick no longer stands. */
    dismiss: () => setProblem(null),
  };
}

export type Attachment = ReturnType<typeof useAttachment>;

/** The "+": opens the device's file picker. */
export function AttachControl({
  attach,
  isDisabled,
  size = "md",
  picture = false,
}: {
  attach: Attachment;
  isDisabled?: boolean;
  size?: "sm" | "md";
  /** Offer pictures only (the input's own check is `pictureProblem`). */
  picture?: boolean;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  const label = t(picture ? "attach.picture" : "attach.add");
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={picture ? "image/*" : undefined}
        hidden
        tabIndex={-1}
        aria-hidden
        data-attach-input
        onChange={(e) => {
          attach.pick(e.target.files?.[0] ?? null);
          // The same file can be picked again after it was removed.
          e.target.value = "";
        }}
      />
      <Tooltip content={label} {...ICON_TIP}>
        <Button
          isIconOnly
          radius="full"
          variant="light"
          size={size}
          aria-label={label}
          data-attach-control
          isDisabled={isDisabled}
          onPress={() => input.current?.click()}
          className="shrink-0 text-foreground/70"
        >
          <Plus className="h-4 w-4" strokeWidth={2} aria-hidden />
        </Button>
      </Tooltip>
    </>
  );
}

/** The attached file, in the input: its name, and the way to take it off. */
export function AttachmentChip({ attach }: { attach: Attachment }) {
  const t = useT(COMMAND_BAR_CATALOGS);
  const file = attach.file;
  if (!file) return null;
  // The chip's width is a length, never a share of its row: the row is as
  // wide as its content, so a share would be read against the whole name and
  // leave the words (and on a phone the send button) no room.
  return (
    <span
      data-attachment
      className="flex min-w-0 max-w-[6.5rem] shrink-0 items-center sm:max-w-[12rem] gap-1.5 rounded-full bg-foreground/[0.07] py-1 pl-2.5 pr-1 type-meta text-foreground ring-1 ring-inset ring-foreground/10"
    >
      <Paperclip
        className="h-3.5 w-3.5 shrink-0 text-foreground/60"
        aria-hidden
      />
      <span className="min-w-0 truncate">{file.name}</span>
      <button
        type="button"
        aria-label={t("attach.remove", { name: file.name })}
        onClick={attach.clear}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-foreground/60 hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <X className="h-3 w-3" aria-hidden />
      </button>
    </span>
  );
}

// ─── Voice ──────────────────────────────────────────────────────────────────

type VoicePhase = "idle" | "starting" | "listening" | "writing";

/**
 * Records in the browser, then asks the pod once for the words. `onText`
 * receives them: the input shows them, the person sends.
 *
 * `stop` ends the recording and writes it down; `cancel` (Esc, the input
 * closed, the page left) ends it and sends nothing: a recording already on
 * its way to the pod is aborted, so it is not written down for nobody. Each
 * start has a number: a recording or an answer that belongs to an earlier or
 * cancelled start is dropped.
 */
export function useDictation({
  onText,
  active = true,
}: {
  onText: (said: string) => void;
  /** The input is in view: only then is the pod asked about dictation. */
  active?: boolean;
}) {
  const door = useVoiceDoor({ active });
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [problem, setProblem] = useState<Words | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  /** The current start; bumped by every start and every cancel. */
  const run = useRef(0);
  /** A start is under way or live (set before the browser is asked). */
  const busy = useRef(false);
  /** The recording on its way to the pod, so that `cancel` can abort it. */
  const sending = useRef<AbortController | null>(null);
  const heard = useRef(onText);
  heard.current = onText;

  function release() {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    recorder.current = null;
  }

  /** Ends everything and sends nothing. */
  function cancel() {
    run.current += 1;
    busy.current = false;
    sending.current?.abort();
    sending.current = null;
    const rec = recorder.current;
    if (rec && rec.state !== "inactive") {
      rec.onstop = null;
      rec.stop();
    }
    release();
    setPhase("idle");
  }

  // Leaving the page stops the microphone; nothing is sent.
  useEffect(() => cancel, []);

  async function write(recording: Blob, mine: number) {
    const refused = recordingRefusal(recording);
    if (refused) {
      busy.current = false;
      setProblem(refused);
      setPhase("idle");
      return;
    }
    setPhase("writing");
    const body = new FormData();
    body.append("file", recording, recordingFileName(recording.type));
    let said: Words | null = null;
    let text: string | null = null;
    const abort = new AbortController();
    sending.current = abort;
    try {
      const res = await fetch(
        `${podUrl().replace(/\/$/, "")}/api/media/transcribe`,
        {
          method: "POST",
          body,
          credentials: "include",
          signal: abort.signal,
        }
      );
      const answer: unknown = await res.json().catch(() => null);
      if (!res.ok) said = transcribeRefusal(res.status, answer);
      else {
        text = transcriptOf(answer);
        if (text === null) said = { key: "voice.empty" };
      }
    } catch {
      said = transcribeRefusal(0);
    }
    // Cancelled (or left) while the pod was writing: the words are dropped.
    if (run.current !== mine) return;
    sending.current = null;
    busy.current = false;
    if (text !== null) heard.current(text);
    setProblem(said);
    setPhase("idle");
  }

  async function start() {
    if (busy.current) return;
    busy.current = true;
    const mine = (run.current += 1);
    setProblem(null);
    setPhase("starting");
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (run.current !== mine) {
        // Cancelled while the browser asked for the microphone.
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      // Held before anything else can throw, so it is always released.
      stream.current = media;
      const rec = new MediaRecorder(media);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        // The base type only: the door reads `audio/*`, codecs aside.
        const type = (rec.mimeType || "audio/webm").split(";")[0]!;
        release();
        void write(new Blob(chunks, { type }), mine);
      };
      recorder.current = rec;
      rec.start();
      setPhase("listening");
    } catch (err) {
      if (run.current !== mine) return;
      release();
      busy.current = false;
      setProblem(recordingProblem(err));
      setPhase("idle");
    }
  }

  /** Ends the recording; the pod then writes it down. */
  function stop() {
    const rec = recorder.current;
    if (rec && rec.state !== "inactive") rec.stop();
  }

  return {
    /** Whether the microphone is drawn at all. */
    shown: door.shown,
    /** No engine yet: the setup door is drawn in its place. */
    setup: door.setup,
    phase,
    problem,
    start: () => void start(),
    stop,
    cancel,
    dismiss: () => setProblem(null),
  };
}

export type Dictation = ReturnType<typeof useDictation>;

/** The microphone; while listening, the stop control in its place. */
export function VoiceControl({
  voice,
  isDisabled,
  size = "md",
}: {
  voice: Dictation;
  isDisabled?: boolean;
  size?: "sm" | "md";
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  if (!voice.shown)
    return voice.setup ? (
      <VoiceSetupPopover variant="icon" size={size} isDisabled={isDisabled} />
    ) : null;
  if (voice.phase === "listening") {
    return (
      <Tooltip content={t("voice.stop")} {...ICON_TIP}>
        <Button
          isIconOnly
          radius="full"
          variant="flat"
          size={size}
          aria-label={t("voice.stop")}
          data-voice-control="stop"
          onPress={voice.stop}
          className="shrink-0 text-status-down"
        >
          <Square className="h-3.5 w-3.5 fill-current" aria-hidden />
        </Button>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={t("voice.start")} {...ICON_TIP}>
      <Button
        isIconOnly
        radius="full"
        variant="light"
        size={size}
        aria-label={t("voice.start")}
        data-voice-control="start"
        isDisabled={
          isDisabled || voice.phase === "writing" || voice.phase === "starting"
        }
        onPress={voice.start}
        className="shrink-0 text-foreground/70"
      >
        {voice.phase === "writing" ? (
          <Spinner size="sm" color="current" />
        ) : (
          <Mic className="h-4 w-4" strokeWidth={2} aria-hidden />
        )}
      </Button>
    </Tooltip>
  );
}

/** In the input while it listens or writes: what the input is doing. */
export function VoiceMark({ voice }: { voice: Dictation }) {
  const t = useT(COMMAND_BAR_CATALOGS);
  if (voice.phase === "idle" || voice.phase === "starting") return null;
  return (
    <span
      role="status"
      data-voice-mark={voice.phase}
      className="flex shrink-0 items-center gap-2 type-meta text-foreground/75"
    >
      {voice.phase === "listening" && (
        <span
          aria-hidden
          className="h-2 w-2 animate-pulse rounded-full bg-status-down motion-reduce:animate-none"
        />
      )}
      {voice.phase === "listening" ? t("voice.listening") : t("voice.writing")}
    </span>
  );
}

/** What went wrong with the file or the dictation, said under the input. */
export function InputSaid({
  attach,
  voice,
}: {
  attach: Attachment;
  voice: Dictation;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  const say = t as (key: string, vars?: Record<string, string>) => string;
  const lines = [attach.problem, voice.problem].filter(
    (w): w is Words => w !== null
  );
  if (lines.length === 0) return null;
  return (
    <div role="status" className="flex flex-col gap-1 px-4 type-meta">
      {lines.map((w) => (
        <p key={w.key} className="text-status-down">
          {say(w.key, w.vars)}
        </p>
      ))}
    </div>
  );
}
