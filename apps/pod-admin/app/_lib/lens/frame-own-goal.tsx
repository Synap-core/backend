"use client";

/**
 * The goal whose Home a page is drawing, told to the frame that draws it. A
 * Home that links to its own goal must not open itself again (concept
 * 3adcbe61, "Side effects"): that link goes to the goal's Progress. Read by
 * `useFrameLinkDoor`.
 */

import { createContext, useContext, type ReactNode } from "react";

export interface FrameOwnGoal {
  goalId: string;
  /** Show the goal's Progress, in place. */
  toProgress: () => void;
}

const FrameOwnGoalContext = createContext<FrameOwnGoal | null>(null);

export function FrameOwnGoalProvider({
  value,
  children,
}: {
  value: FrameOwnGoal;
  children: ReactNode;
}) {
  return (
    <FrameOwnGoalContext.Provider value={value}>
      {children}
    </FrameOwnGoalContext.Provider>
  );
}

export function useFrameOwnGoal(): FrameOwnGoal | null {
  return useContext(FrameOwnGoalContext);
}
