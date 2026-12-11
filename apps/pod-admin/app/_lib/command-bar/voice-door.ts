"use client";

/**
 * Whether dictation can work here: the pod's transcription door says it is
 * configured (`GET /api/media/transcribe`) and this browser can record. Read
 * once per page and kept: a pod's transcription provider does not change
 * while a page is open.
 *
 * Read only while the input that carries the microphone is in view
 * (`active`): the ⌘K bar is mounted, closed, on every page, and asking on
 * every page load cost a pod-to-IS round trip of 0.85 to 6.2 s beside the
 * first hop of every /open page (11 Dec 2026). The answer is kept across
 * opens (`staleTime`), so the second open draws the microphone at once.
 */

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { POD_URL } from "../../../lib/trpc";
import { micShown, voiceDoorStatus, type VoiceDoorStatus } from "./voice-model";

export function useVoiceDoor({
  active = true,
}: {
  /** The input is in view (the ⌘K bar is open, Home's pill is drawn). */
  active?: boolean;
} = {}): { shown: boolean; status: VoiceDoorStatus } {
  // Known only in the browser, after the first draw (the server has none).
  const [records, setRecords] = useState(false);
  useEffect(() => {
    setRecords(
      typeof MediaRecorder !== "undefined" &&
        typeof navigator.mediaDevices?.getUserMedia === "function"
    );
  }, []);
  const read = useQuery({
    queryKey: ["media-transcribe-status"],
    queryFn: async () => {
      const res = await fetch(
        `${POD_URL.replace(/\/$/, "")}/api/media/transcribe`,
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
    enabled: records && (active || true), // NEGCTL
    staleTime: 10 * 60_000,
    retry: 0,
  });
  const status: VoiceDoorStatus = read.data ?? {
    state: read.isError ? "failed" : "loading",
  };
  return { shown: micShown(status, records), status };
}
