"use client";

/**
 * A running module frame's dictation, for React (`module-frame.tsx`; frame
 * contract 55, `frame-dictation.ts`): the frame's sandbox cannot record, so
 * the HOST owns the microphone and the pod's one transcription door, and only
 * the transcript crosses to the frame. The command bar's host does the same
 * for its cell (`command-bar-frame.tsx`); this is that logic for any frame
 * whose cell DECLARES `dictate`, through the same `useDictation`.
 *
 * `enabled` is the cell's declaration (`cellMayDictate` / local pack
 * `declaresFrameDictation`). A frame that did not declare it is posted
 * nothing and answered nothing. A declared one is told `synap:dictation`
 * once it has started and again when it changes; it asks with
 * `synap:dictate`, from its own window only, and hears `synap:dictated` as
 * the phases happen. Audio never crosses. The recording stops (nothing is
 * sent) when the frame stops or unmounts.
 */

import { createElement, useEffect, useRef, type ReactElement } from "react";
import {
  frameDictatedMessage,
  frameDictationMessage,
  parseFrameDictate,
  parseFrameDictationAsk,
  postToFrame,
  type CellBridgeTarget,
  type FrameDictatedReason,
  type FrameDictatedState,
} from "@synap-core/types/cell-bridge";
import { useDictation } from "../../command-bar/input-extras";
import { dictationReason } from "../../command-bar/voice-model";

export function useFrameDictation(input: {
  /** The cell declares `dictate` and is as a person installed it. */
  enabled: boolean;
  frame: () => CellBridgeTarget | null;
  /** The frame is running and has started (its init is done). */
  active: boolean;
}): void {
  const { enabled, active } = input;
  const on = enabled && active;
  const frameRef = useRef(input.frame);
  frameRef.current = input.frame;
  const dictated = useRef<string | null>(null);
  const dictating = useRef(false);

  const voice = useDictation({
    onText: (said) => {
      dictated.current = said;
    },
    // The pod's door is asked only for a frame that declared it.
    active: on,
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const available = on && voice.shown;
  const availableRef = useRef(available);
  availableRef.current = available;

  const tell = (
    state: FrameDictatedState,
    extra?: { text?: string; reason?: FrameDictatedReason }
  ) => {
    const frame = frameRef.current();
    if (frame) postToFrame(frame, frameDictatedMessage(state, extra));
  };
  const tellRef = useRef(tell);
  tellRef.current = tell;

  // Whether the host takes a dictate request: once the frame has started and
  // on every change (the pod's door answering, the frame starting again); and
  // whenever the frame asks (it may mount after the first post).
  const tellAvailability = () => {
    const frame = frameRef.current();
    if (frame)
      postToFrame(
        frame,
        frameDictationMessage(
          availableRef.current ? "available" : "unavailable"
        )
      );
  };
  const tellAvailabilityRef = useRef(tellAvailability);
  tellAvailabilityRef.current = tellAvailability;
  useEffect(() => {
    if (!on) return;
    tellAvailabilityRef.current();
  }, [on, available]);

  // Its dictate requests: this frame's window at the sandbox's opaque origin
  // only; any other window's, and a frame that did not declare it, are not
  // heard.
  useEffect(() => {
    if (!on) return;
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current();
      if (!frame || event.source !== frame || event.origin !== "null") return;
      if (parseFrameDictationAsk(event.data)) {
        tellAvailabilityRef.current();
        return;
      }
      const ask = parseFrameDictate(event.data);
      if (!ask) return;
      if (ask.action === "start") {
        if (!availableRef.current) {
          tellRef.current("error", { reason: "unavailable" });
          return;
        }
        dictating.current = true;
        dictated.current = null;
        voiceRef.current.start();
      } else if (ask.action === "stop") voiceRef.current.stop();
      else {
        dictating.current = false;
        voiceRef.current.cancel();
        tellRef.current("idle");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [on]);

  // The phases, told as they happen; at the end the words (idle + text) or a
  // reason code (error). A recording nobody asked for is never reported.
  const { phase, problem } = voice;
  useEffect(() => {
    if (!dictating.current) return;
    if (phase === "listening") tellRef.current("listening");
    else if (phase === "writing") tellRef.current("transcribing");
    else if (phase === "idle") {
      dictating.current = false;
      const text = dictated.current;
      dictated.current = null;
      if (text) tellRef.current("idle", { text });
      else if (problem)
        tellRef.current("error", { reason: dictationReason(problem) });
      else tellRef.current("idle");
    }
  }, [phase, problem]);

  // The frame stopped (or was never declared): the microphone stops and
  // nothing is sent. Unmounting does the same (`useDictation` cancels).
  useEffect(() => {
    if (on) return;
    dictating.current = false;
    dictated.current = null;
    voiceRef.current.cancel();
  }, [on]);
}

/**
 * The dictation of one frame as a component, so that its hooks (the recorder
 * and the pod's door, a React Query read) exist only for a frame that
 * declared `dictate`: an undeclared frame renders `null` and runs none of
 * them (no query observer, no QueryClient needed).
 */
export function FrameDictationSlot(props: {
  enabled: boolean;
  frame: () => CellBridgeTarget | null;
  active: boolean;
}): ReactElement | null {
  return props.enabled ? createElement(FrameDictation, props) : null;
}

function FrameDictation(props: {
  frame: () => CellBridgeTarget | null;
  active: boolean;
}): null {
  useFrameDictation({ ...props, enabled: true });
  return null;
}
