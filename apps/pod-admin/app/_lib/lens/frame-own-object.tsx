"use client";

/**
 * The object whose page is being drawn, told to the frame that draws it. A
 * page that links to its own object must not open itself again: that link goes
 * to the object's normal version (`object/views/object-versions.tsx`). Read by
 * `useFrameLinkDoor`.
 */

import { createContext, useContext } from "react";

export interface FrameOwnObject {
  id: string;
  /** Show the object's normal version, in place. */
  toNormal: () => void;
}

const FrameOwnObjectContext = createContext<FrameOwnObject | null>(null);

export const FrameOwnObjectProvider = FrameOwnObjectContext.Provider;

export function useFrameOwnObject(): FrameOwnObject | null {
  return useContext(FrameOwnObjectContext);
}
