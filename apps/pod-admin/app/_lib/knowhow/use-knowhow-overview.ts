"use client";

/**
 * `knowhow.overview`: every skill and rule the viewer can see, each with how
 * the pod delivers it and why. The server's answer, so a Know-how screen never
 * works delivery out again in the browser. Read again on every mount
 * (`staleTime: 0`): turning a skill on or writing one happens on its own page.
 */

import { useEffect } from "react";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { trpc } from "../../../lib/trpc";

export function useKnowhowOverview() {
  const read = trpc.knowhow.overview.useQuery(undefined, {
    staleTime: 0,
    retry: false,
  });
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  return read;
}
