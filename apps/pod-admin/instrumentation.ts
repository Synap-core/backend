import type { Instrumentation } from "next";
import { getErrorLedger } from "./lib/error-ledger";

/**
 * Next calls this for every server error (render, route handler, server
 * action, proxy). It feeds the error ledger that `/api/health` reads, so a
 * console that is up but failing renders says so (10 Dec 2026: every page 500
 * while health stayed green). Node runtime only; the standalone server runs
 * nothing else. Never throws: a failure to record must not become a second
 * error. Next's own logging of the error is untouched.
 */
export const onRequestError: Instrumentation.onRequestError = (
  err,
  _request,
  context
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    getErrorLedger().record(err, {
      routeType: context.routeType,
      routePath: context.routePath,
    });
  } catch {
    // The ledger is a signal, not a dependency.
  }
};
