"use client";

/**
 * Who hosts the bar when it is not laid over a page: `/desktop/palette`,
 * which is nothing but the bar. The page reports itself up to
 * `CommandBarProvider` (as a shell reports its role), and the bar then draws
 * with no backdrop and no top offset. Null everywhere else.
 */

import { createContext, useContext } from "react";
import type { CommandBarHostItem } from "@synap-core/types/cell-bridge";
import type { DesktopApp } from "../../../lib/desktop-app";

export interface CommandBarHost {
  /** The desktop app whose window this is; null in a browser. */
  app: DesktopApp | null;
  /** What this computer offers, beside the pod's own items. */
  items: readonly CommandBarHostItem[];
  /** The window is hidden while the bar stays open: the person looked elsewhere. */
  away: boolean;
  /** The bar was closed. */
  onClosed?: () => void;
}

const HostContext = createContext<CommandBarHost | null>(null);
const ReportContext = createContext<
  ((host: CommandBarHost | null) => void) | null
>(null);

export const CommandBarHostProvider = HostContext.Provider;
export const CommandBarHostReport = ReportContext.Provider;

export function useCommandBarHost(): CommandBarHost | null {
  return useContext(HostContext);
}

/** How the page that hosts the bar says so. */
export function useReportCommandBarHost() {
  return useContext(ReportContext);
}
