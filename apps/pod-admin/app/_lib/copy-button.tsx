"use client";

/**
 * Copy text to the clipboard, and the one way a failure's technical detail
 * reaches the reader: never appended to the sentence (`HTTP 503`, a stack
 * message), only behind a small "Copy details" control they can paste into a
 * message to whoever runs the pod.
 */

import { useState } from "react";
import { Button } from "@heroui/react";
import { AlertCircle, Check, Copy, type LucideIcon } from "lucide-react";

export function CopyButton({
  text,
  label,
  copiedLabel = "Copied",
  size = "sm",
  variant = "flat",
  color = "default",
  ariaLabel,
  icon = Copy,
  className,
  onResult,
}: {
  text: string;
  label: string;
  copiedLabel?: string;
  size?: "sm" | "md";
  variant?: "flat" | "light" | "solid";
  /** `primary` = the dialog's ONE filled act. */
  color?: "default" | "primary";
  ariaLabel?: string;
  /** Beside the label until it is copied. */
  icon?: LucideIcon;
  className?: string;
  /**
   * Told whether the clipboard took the text: a caller that must say so
   * (a live region, a failure line) hears it here; the button itself still
   * reads "Copied" only on success.
   */
  onResult?: (ok: boolean) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      onResult?.(true);
    } catch {
      // A rejected clipboard write must not say "Copied".
      onResult?.(false);
    }
  };
  const Icon = copied ? Check : icon;
  return (
    <Button
      size={size}
      variant={variant}
      color={color}
      radius="md"
      className={className}
      startContent={<Icon className="h-3.5 w-3.5" />}
      onPress={() => void copy()}
      aria-label={ariaLabel}
    >
      {copied ? copiedLabel : label}
    </Button>
  );
}

/** A failure: one fixed human sentence + (optionally) the detail, copy-only. */
export function ErrorNote({
  message,
  detail,
}: {
  message: string;
  detail?: string | null;
}) {
  return (
    <div
      className="flex flex-col items-start gap-1.5 rounded-medium bg-danger/10 p-3 type-caption text-danger ring-1 ring-inset ring-danger/30"
      role="alert"
    >
      <span className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{message}</span>
      </span>
      {detail ? (
        <CopyButton
          text={detail}
          label="Copy details"
          variant="light"
          ariaLabel="Copy the technical details of this error"
        />
      ) : null}
    </div>
  );
}

/** The technical detail of a caught error, for "Copy details" only. */
export function errorDetail(err: unknown): string {
  // raw-detail: only ever handed to "Copy details", never drawn
  return err instanceof Error ? err.message : String(err);
}
