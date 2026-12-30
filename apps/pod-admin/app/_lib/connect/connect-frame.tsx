"use client";

/**
 * The broker's Connect UI, in a frame on the connect page of a person who came
 * from an app (`lib/connect-frame.ts` says why, which origin is trusted, and
 * what the frame may do). Pure drawing and listening: what a message MEANS
 * (confirm with the pod's own read, stay, retry, go back) is the hook's
 * (`useProviderConnect`).
 *
 *   - a message counts only from the trusted origin AND this frame's window;
 *   - `ready` stops the timer; none within `CONNECT_FRAME_TIMEOUT_MS` is
 *     `onTimeout` (the page keeps today's flow: a link to open by hand);
 *   - focus moves to the frame when it is drawn, and its `title` names it.
 */

import { useEffect, useRef } from "react";
import {
  CONNECT_FRAME_SANDBOX,
  CONNECT_FRAME_TIMEOUT_MS,
  readConnectFrameMessage,
  type ConnectFrameEvent,
} from "../../../lib/connect-frame";

export function ConnectFrame({
  src,
  origin,
  title,
  onEvent,
  onTimeout,
  timeoutMs = CONNECT_FRAME_TIMEOUT_MS,
}: {
  src: string;
  /** The trusted origin of `src` (checked by the caller). */
  origin: string;
  /** The frame's accessible name. */
  title: string;
  onEvent: (event: ConnectFrameEvent) => void;
  onTimeout: () => void;
  timeoutMs?: number;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const handlers = useRef({ onEvent, onTimeout });
  handlers.current = { onEvent, onTimeout };

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      timer = undefined;
      handlers.current.onTimeout();
    }, timeoutMs);
    const listen = (message: MessageEvent) => {
      const event = readConnectFrameMessage(message, {
        origin,
        source: frame.current?.contentWindow ?? null,
      });
      if (!event) return;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      handlers.current.onEvent(event);
    };
    window.addEventListener("message", listen);
    return () => {
      window.removeEventListener("message", listen);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [src, origin, timeoutMs]);

  // The Connect button that was pressed is gone: focus lands in the frame.
  useEffect(() => {
    frame.current?.focus();
  }, [src]);

  return (
    <iframe
      ref={frame}
      src={src}
      title={title}
      sandbox={CONNECT_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      data-connect-frame=""
      className="h-[34rem] max-h-[80dvh] w-full rounded-lg border border-foreground/10 bg-background"
    />
  );
}
