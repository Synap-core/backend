"use client";

import { createContext, useContext, type ReactNode } from "react";

const DesktopWindowContext = createContext(false);

/** Set once by the root layout (`isDesktopWindow`, `lib/desktop-window.ts`). */
export function DesktopWindowProvider({
  value,
  children,
}: {
  value: boolean;
  children: ReactNode;
}) {
  return (
    <DesktopWindowContext.Provider value={value}>
      {children}
    </DesktopWindowContext.Provider>
  );
}

/** This page is one window of the desktop app: draw the thing, not the console around it. */
export function useDesktopWindow(): boolean {
  return useContext(DesktopWindowContext);
}
