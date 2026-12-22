"use client";

/**
 * The project a page sits in, told to the cells it places (founder, 21 Dec
 * 2026: a goal opens INSIDE its project). A cell's "open this goal" intent
 * (`window.synap.open("track", id)`) lands on the project's own goal page
 * when the page that placed the cell is in a project; anywhere else it keeps
 * the object's own page (`/open/track/<id>`). Read by `useFrameLinkDoor`.
 */

import { createContext, useContext, type ReactNode } from "react";

const FrameProjectContext = createContext<string | null>(null);

export function FrameProjectProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  return (
    <FrameProjectContext.Provider value={projectId}>
      {children}
    </FrameProjectContext.Provider>
  );
}

/** The project the placing page sits in, or null. */
export function useFrameProject(): string | null {
  return useContext(FrameProjectContext);
}
