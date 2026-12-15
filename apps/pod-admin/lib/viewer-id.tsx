"use client";

/**
 * The signed-in person's user id (the proxy's `x-pod-admin-id`, the same id
 * the pod writes as a request's `reviewedBy`), for a page that says "you"
 * about the reader's own act. Null on a page the proxy does not gate, and in
 * a test that draws a component alone: then nothing reads as "you".
 */

import { createContext, useContext } from "react";

const ViewerIdContext = createContext<string | null>(null);

export const ViewerIdProvider = ViewerIdContext.Provider;

export function useViewerId(): string | null {
  return useContext(ViewerIdContext);
}
