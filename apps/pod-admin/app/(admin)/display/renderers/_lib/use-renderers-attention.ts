"use client";

/**
 * Renderers' source for the place frame's "Needs attention" strip
 * (`../../_lib/use-display-attention.ts`). Same queries, and so the same
 * cache, as the Renderers card: the strip costs no extra request.
 */
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import type { AttentionItem } from "../../_lib/attention";
import { en, fr } from "./copy";
import {
  isForbidden,
  readRenderersUpdates,
  renderersAttention,
  SYNAP_RENDERERS_SLUG,
  type RenderersLine,
  type RenderersStatusRead,
  type RenderersUpdatesRead,
} from "./renderers-model";

const CATALOGS = { en, fr };

export function useRenderersAttention(enabled: boolean): AttentionItem[] {
  const t = useT(CATALOGS);
  const status = trpc.renderers.status.useQuery(undefined, {
    retry: false,
    enabled,
  });
  // The same read as the card: Synap's own pack's updates.
  const updatesRead = trpc.renderers.updates.useQuery(
    { bundleSlug: SYNAP_RENDERERS_SLUG },
    { retry: false, enabled }
  );
  const parsed = readRenderersStatus(status.data);
  const statusRead: RenderersStatusRead = status.isLoading
    ? { read: "loading" }
    : status.isError || !parsed
      ? { read: "failed" }
      : { read: "ok", status: parsed };
  const updates: RenderersUpdatesRead = updatesRead.isLoading
    ? { read: "loading" }
    : isForbidden(updatesRead.error)
      ? { read: "forbidden" }
      : updatesRead.isError
        ? { read: "failed" }
        : { read: "ok", state: readRenderersUpdates(updatesRead.data) };
  const say = (l: RenderersLine) =>
    (t as unknown as (k: string, p?: Record<string, string>) => string)(
      l.key,
      l.params
    );
  if (!enabled) return [];
  return renderersAttention({ status: statusRead, updates }).map(
    (a): AttentionItem => ({
      key: a.key,
      tab: "renderers",
      tone: a.tone,
      text: say(a.line),
      mark: say(a.mark),
    })
  );
}
