"use client";

/**
 * Whether dictation can work here: the pod's transcription door says it is
 * configured (`GET /api/media/transcribe`) and this browser can record. Read
 * once per page and kept: a pod's engines rarely change while a page is
 * open, and what changes them there asks again. The same answer carries the dictation engines, in
 * the pod's order: the setup list and the Dictation section read them here,
 * never through a second read.
 *
 * Read only while the input that carries the microphone is in view
 * (`active`): the ⌘K bar is mounted, closed, on every page, and asking on
 * every page load cost a pod-to-IS round trip of 0.85 to 6.2 s beside the
 * first hop of every /open page (11 Dec 2026). The answer is kept across
 * opens (`staleTime`), so the second open draws the microphone at once.
 * Home's pill is always in view, so it asks as soon as it is drawn.
 *
 * Neither the microphone nor the setup door is drawn while the answer is
 * unknown (loading, or a failed read): a failed read is asked once more
 * before the input gives up, so one slow answer from the AI service does
 * not leave the input without either.
 */

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { podUrl } from "../../../lib/pod-address";
import { micShown, voiceDoorStatus, type VoiceDoorStatus } from "./voice-model";
import { setupDoorShown } from "./voice-setup-model";

/** The status read's cache key: adding an engine asks again at once. */
export const VOICE_DOOR_QUERY_KEY = ["media-transcribe-status"] as const;

export function useVoiceDoor({
  active = true,
}: {
  /** The input is in view (the ⌘K bar is open, Home's pill is drawn). */
  active?: boolean;
} = {}): {
  shown: boolean;
  /** No engine yet: the setup door is drawn in the microphone's place. */
  setup: boolean;
  /** This browser can record (known after the first draw). */
  records: boolean;
  status: VoiceDoorStatus;
  /** A read is in flight (the first, or one asked again). */
  fetching: boolean;
  /** Ask again now (the setup list, as it opens: a change since shows). */
  refetch: () => void;
} {
  // Known only in the browser, after the first draw (the server has none).
  const [records, setRecords] = useState(false);
  useEffect(() => {
    setRecords(
      typeof MediaRecorder !== "undefined" &&
        typeof navigator.mediaDevices?.getUserMedia === "function"
    );
  }, []);
  const read = useQuery({
    queryKey: VOICE_DOOR_QUERY_KEY,
    queryFn: async () => {
      const res = await fetch(
        `${podUrl().replace(/\/$/, "")}/api/media/transcribe`,
        { credentials: "include" }
      );
      const status = voiceDoorStatus(
        res.ok,
        await res.json().catch(() => null)
      );
      // A failed read is not kept as an answer: the next page asks again.
      if (status.state === "failed") throw new Error("transcription status");
      return status;
    },
    // A browser that cannot record never asks; a closed input does not yet.
    enabled: records && active,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  const status: VoiceDoorStatus = read.data ?? {
    state: read.isError ? "failed" : "loading",
  };
  return {
    shown: micShown(status, records),
    setup: setupDoorShown(status, records),
    records,
    status,
    fetching: read.isFetching,
    refetch: () => void read.refetch(),
  };
}
