"use client";

/**
 * The console's address as the current page reads it (`console-filters.ts`
 * says what each part means). Under a Suspense boundary (`useSearchParams`).
 */
import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { OPEN_PARAM, SPACE_PARAM } from "../display-tabs";
import { queryOf } from "./console-filters";

export function useConsoleQuery(): {
  /** Every pair of the address's query. */
  query: Record<string, string>;
  /** The open item's key, or null: the section's list. */
  open: string | null;
  /** The Space filter: null = every space. */
  space: string | null;
  /** Another filter of the section, by its query name. */
  param: (name: string) => string | null;
} {
  const params = useSearchParams();
  const text = params?.toString() ?? "";
  return useMemo(() => {
    const query = queryOf(new URLSearchParams(text));
    return {
      query,
      open: query[OPEN_PARAM] || null,
      space: query[SPACE_PARAM] || null,
      param: (name: string) => query[name] || null,
    };
  }, [text]);
}
