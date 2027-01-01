"use client";

/**
 * The bar while its cell starts (finding 8f1259ee): ⌘K pressed before the
 * warm frame is ready opens THIS at once, where the cell will draw (the same
 * overlay and box, `COMMAND_BAR_OVERLAY_CLASS` / `COMMAND_BAR_BOX_CLASS`), a
 * field that keeps what is typed and one line saying the bar is opening. The
 * words are the opening's: once the cell is ready it opens on them (its show
 * message's `query`, frame contract 38); if it fails to start, pod admin's
 * bar opens on them (`resolved-command-bar.tsx`). Nothing typed is lost and
 * nothing runs here: it only holds the words.
 *
 * Drawn with the host's `--synap-*` tokens only. Escape, or a click outside
 * the box, closes it, as the cell's overlay does.
 */

import { useEffect, useRef } from "react";
import { frameT } from "../object/content/frame-copy";
import { useCommandBarHost } from "./command-bar-host";
import {
  COMMAND_BAR_BARE_BOX_CLASS,
  COMMAND_BAR_BARE_OVERLAY_CLASS,
} from "./command-bar-frame";
import {
  COMMAND_BAR_BOX_CLASS,
  COMMAND_BAR_FIELD_BOX_STYLE,
  COMMAND_BAR_FIELD_CLASS,
  COMMAND_BAR_FIELD_NOTE_STYLE,
  COMMAND_BAR_FIELD_STYLE,
  COMMAND_BAR_OVERLAY_CLASS,
} from "./command-bar-place";

export function CommandBarStarting({
  words,
  onWords,
  onClose,
}: {
  /** What is typed so far (the opening's words, first). */
  words: string;
  onWords: (words: string) => void;
  onClose: () => void;
}) {
  const t = frameT();
  const bare = useCommandBarHost() !== null;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      data-command-bar-starting
      className={
        bare ? COMMAND_BAR_BARE_OVERLAY_CLASS : COMMAND_BAR_OVERLAY_CLASS
      }
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal
        aria-label={t("commandBar.label")}
        aria-busy
        className={bare ? COMMAND_BAR_BARE_BOX_CLASS : COMMAND_BAR_BOX_CLASS}
        style={COMMAND_BAR_FIELD_BOX_STYLE}
      >
        <input
          ref={inputRef}
          type="text"
          value={words}
          onChange={(e) => onWords(e.target.value)}
          // The one control: Tab stays on it (the dialog is modal).
          onKeyDown={(e) => {
            if (e.key === "Tab") e.preventDefault();
          }}
          placeholder={t("commandBar.placeholder")}
          aria-label={t("commandBar.placeholder")}
          autoComplete="off"
          spellCheck={false}
          className={COMMAND_BAR_FIELD_CLASS}
          style={COMMAND_BAR_FIELD_STYLE}
        />
        <p role="status" style={COMMAND_BAR_FIELD_NOTE_STYLE}>
          {t("commandBar.starting")}
        </p>
      </div>
    </div>
  );
}
