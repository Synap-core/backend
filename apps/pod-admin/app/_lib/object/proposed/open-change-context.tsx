"use client";

/**
 * The page's own way to open a waiting change IN PLACE, for a door drawn
 * inside the object's body (its next step's Review): the same as the chip,
 * never a reload through `/proposal/<id>` that lands back on this page
 * (review 0d30741a). Its own module, so a door can read it without
 * importing the request card.
 */

import { createContext, useContext } from "react";

export interface OpenChangeInPlace {
  /** The change waits on this page, so it can open here. */
  has: (proposalId: string) => boolean;
  open: (proposalId: string) => void;
}

const OpenChangeContext = createContext<OpenChangeInPlace | null>(null);

export const OpenChangeProvider = OpenChangeContext.Provider;

/** Null outside an object page that draws its waiting changes. */
export function useOpenChangeInPlace(): OpenChangeInPlace | null {
  return useContext(OpenChangeContext);
}
