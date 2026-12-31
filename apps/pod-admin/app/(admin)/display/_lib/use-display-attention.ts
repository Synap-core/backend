"use client";

/**
 * Every source of the place frame's "Needs attention" strip, in ONE list.
 * A tab adds its source here: one hook that returns its items (empty while
 * it loads or when nothing needs a person). Each call is unconditional, so
 * the hook order never changes (rules of hooks). Only a pod admin can act on
 * one, so a member has none and reads nothing for it.
 */
import { useConsoleRole } from "../../components/side-nav-role";
import { useRenderersAttention } from "../renderers/_lib/use-renderers-attention";
import type { AttentionItem } from "./attention";

export function useDisplayAttention(): AttentionItem[] {
  return useRenderersAttention(useConsoleRole() === "admin");
}
