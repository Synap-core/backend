"use client";

/**
 * Every source of the Display page's "Needs attention" strip, in ONE list.
 * A tab adds its source here: one hook that returns its items (empty while
 * it loads or when nothing needs a person). Each call is unconditional, so
 * the hook order never changes (rules of hooks).
 */
import { useRenderersAttention } from "../renderers/_lib/use-renderers-attention";
import { useViewsAttention } from "../views/_lib/use-views-attention";
import type { AttentionItem } from "./attention";

export function useDisplayAttention(): AttentionItem[] {
  return [...useViewsAttention(), ...useRenderersAttention()];
}
