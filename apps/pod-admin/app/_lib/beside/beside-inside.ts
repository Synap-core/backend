"use client";

/**
 * Whether this is drawn INSIDE the beside panel (`beside-panel.tsx` says so
 * around its body). The panel is one slot: a frame in it is not told it can
 * open beside (`useFrameBesideKinds`), so it never offers a panel in a panel.
 */

import { createContext } from "react";

export const BesideInsideContext = createContext(false);
