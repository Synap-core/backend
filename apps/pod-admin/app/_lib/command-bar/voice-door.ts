"use client";

/**
 * Whether dictation can work here: the pod's transcription door says it is
 * configured (`GET /api/media/transcribe`) and this browser can record. Read
 * once per page and kept: a pod's transcription provider does not change
 * while a page is open.
 */

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { podUrl } from "../../../lib/pod-address";
import { micShown, voiceDoorStatus, type VoiceDoorStatus } from "./voice-model";

export function useVoiceDoor(): { shown: boolean; status: VoiceDoorStatus } {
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
    // A browser that cannot record never asks.
    enabled: records,
    staleTime: 10 * 60_000,
    retry: 0,
  });
  const status: VoiceDoorStatus = read.data ?? {
    state: read.isError ? "failed" : "loading",
  };
  return { shown: micShown(status, records), status };
}
