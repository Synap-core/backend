"use client";

/**
 * The ONE write of a kind's look, as the change dialog sent it before the
 * console: `profiles.setProfileRendererOverride` (governed: it applies when
 * the change is the viewer's to make, else it is sent for review), sent in a
 * space the viewer is a member of (`workspaceProcedure`, `writeSpaceFor`).
 * Both the look's inspector (change a part) and a cell's "Apply to a kind"
 * call it, so a look is changed through one door wherever it is changed.
 *
 * A change is for "Only me" or "Everyone in the pod": the console reads the
 * pod's looks with no space rung, so a space-wide choice has no place here.
 */
import { addToast } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { trpc } from "../../../../../lib/trpc";
import { kindLooksT } from "./copy";
import {
  PART_CONTENT_KIND,
  lookWriteOutcome,
  writeSpaceFor,
  type LookPart,
  type LookScope,
} from "./kind-looks-model";

export type LookWriteState =
  { kind: "proposed"; proposalId: string | null } | { kind: "applied" };

export interface LookWrite {
  kind: { slug: string; name: string; workspaceId: string | null };
  part: LookPart;
  /** The cell that draws the part; null = back to the next choice (reset). */
  cellKey: string | null;
  scope: LookScope;
}

/**
 * What this page sent, per kind, until the page is left: a change sent for
 * review shows "Sent for review" with its request wherever the kind shows
 * (its tile, its open look, a cell's Apply), never "done". Kept in the
 * page's memory only: the pod's answer is the proposal itself.
 */
let written: ReadonlyMap<string, LookWriteState> = new Map();
const listeners = new Set<() => void>();
function record(slug: string, state: LookWriteState) {
  written = new Map(written).set(slug, state);
  listeners.forEach((l) => l());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** What was sent for each kind from this page (`record`). */
export function useLookStates(): ReadonlyMap<string, LookWriteState> {
  return useSyncExternalStore(
    subscribe,
    () => written,
    () => written
  );
}

export function useLookWrite() {
  const t = kindLooksT();
  const utils = trpc.useUtils();
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  const write = useMutation({
    mutationFn: (a: {
      input: Parameters<
        typeof utils.client.profiles.setProfileRendererOverride.mutate
      >[0];
      workspaceId: string;
    }) =>
      utils.client.profiles.setProfileRendererOverride.mutate(a.input, {
        context: { workspaceId: a.workspaceId },
      }),
  });
  const send = (change: LookWrite, onDone?: () => void) => {
    const ws = writeSpaceFor({
      scope: change.scope,
      lens: null,
      kindWorkspaceId: change.kind.workspaceId,
      mySpaceIds: (mySpaces.data ?? []).map((w) => w.id),
    });
    if (!ws) {
      addToast({ title: t("change.noSpace"), color: "danger" });
      return;
    }
    write.mutate(
      {
        input: {
          profileSlug: change.kind.slug,
          contentKind: PART_CONTENT_KIND[change.part],
          ref: change.cellKey
            ? { kind: "cell", cellKey: change.cellKey, props: {} }
            : null,
          scope: change.scope,
        },
        workspaceId: ws,
      },
      {
        onSuccess: (res) => {
          const outcome = lookWriteOutcome(res);
          record(change.kind.slug, outcome);
          const name = change.kind.name;
          addToast({
            title:
              outcome.kind === "proposed"
                ? t("toast.proposed", { name })
                : change.cellKey
                  ? t("toast.applied", { name })
                  : t("toast.reset", { name }),
            color: "default",
          });
          onDone?.();
          void utils.profiles.kindLooks.invalidate();
          void utils.surfaces.usageHealth.invalidate();
        },
        onError: (err) => {
          addToast({
            title: t("change.failed", { reason: err.message }),
            color: "danger",
          });
        },
      }
    );
  };
  const isPending = write.isPending;
  return { send, isPending };
}
