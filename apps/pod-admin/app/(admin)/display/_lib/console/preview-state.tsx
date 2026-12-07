"use client";

/**
 * The three ways a Display preview can be without a drawing, each its own
 * state (founder, 7 Dec 2026; ui-composition §2), never one dressed as
 * another:
 *
 *   empty   NOTHING TO SHOW (invite): the thing draws a subject (a record,
 *           a view, a document) and the preview has none to give it. One
 *           action that gives it one (Real data, Apply to a kind, Used by).
 *   failed  COULDN'T DRAW (explain + Try again): a read failed. The pod's
 *           error, never "nothing here".
 *   app     DRAWN BY THE APP ONLY (reassure): the Synap app draws it, pod
 *           admin cannot. Nothing is wrong; the door to the app, or the
 *           step that gives it a look pod admin can draw.
 *
 * What a frame says once it runs (a cell that stops) is the frame's own
 * state (`module-frame`, `draw-failure`), not this one.
 */
import { Button } from "@heroui/react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ResourceRowError } from "../../../components/resource-row";
import { IdentityMark } from "./cell-thumb";

export type PreviewStateKind = "empty" | "failed" | "app";

export function PreviewState({
  kind,
  Icon,
  color,
  title,
  body,
  action,
  onRetry,
  door,
}: {
  kind: PreviewStateKind;
  Icon: LucideIcon;
  color?: string;
  title: string;
  body?: ReactNode;
  /** empty / app: the ONE action that changes it. */
  action?: { label: string; onPress: () => void } | null;
  /** failed: Try again. */
  onRetry?: () => void;
  /** app: the door out to the app ("Open in app"). */
  door?: ReactNode;
}) {
  if (kind === "failed") {
    return (
      <div role="status" data-preview-state="failed">
        <ResourceRowError
          message={title}
          hint={
            body ? (
              <p className="max-w-sm text-center text-[12px] text-foreground/65">
                {body}
              </p>
            ) : undefined
          }
          onRetry={onRetry}
        />
      </div>
    );
  }
  return (
    <div
      role="status"
      data-preview-state={kind}
      className="flex flex-col items-center gap-2 px-3 py-6 text-center"
    >
      <div className="h-10">
        <IdentityMark Icon={Icon} color={color} />
      </div>
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      {body && (
        <p className="max-w-sm text-[12px] text-foreground/65">{body}</p>
      )}
      {(action || door) && (
        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          {action && (
            <Button
              size="sm"
              variant="flat"
              radius="md"
              onPress={action.onPress}
            >
              {action.label}
            </Button>
          )}
          {door}
        </div>
      )}
    </div>
  );
}
