/**
 * The Hub's seam of the door report (`access/door-report.ts`): a route that
 * declares a rule (`hubDoor(…)` in its registration) is judged after sign-in,
 * and refused nothing. Mounted after the session middleware, so the request's
 * own session counts.
 */

import type { Context, MiddlewareHandler, Next } from "hono";
import { matchedRoutes } from "hono/route";
import {
  reportDoor,
  type DoorOutcome,
  type ReportedDoor,
} from "../../../access/door-report.js";
import { hubDoorOf } from "../../../access/door-rule.js";
import { toOpenApiPath } from "../rest/_codecs/_register.js";
import type { HubVariables } from "../rest/_shared.js";
import { hubRelativePath } from "./auth-skip.js";

type HubContext = Context<{ Variables: HubVariables }>;

/** A body larger than this is not read for the report. */
const MAX_BODY_BYTES = 1_000_000;

/**
 * The rule of the route that will answer, and where it sits among the matched
 * ones. Hono answers with the first route matched, so a later one's rule
 * (`/x/:id` behind `/x/active`) is not this call's.
 */
function ruledRoute(c: HubContext): { door: ReportedDoor; at: number } | null {
  const routes = matchedRoutes(c);
  const own = routes.find((r) => r.method !== "ALL");
  if (!own) return null;
  const at = routes.findIndex(
    (r) =>
      r.method === own.method && r.path === own.path && !!hubDoorOf(r.handler)
  );
  const rule = at < 0 ? undefined : hubDoorOf(routes[at]!.handler);
  if (!rule) return null;
  const name = `${own.method} ${toOpenApiPath(hubRelativePath(own.path))}`;
  return { door: { kind: "hub route", name, rule }, at };
}

/** The path parameters as the route at `at` names them (Hono reads them by index). */
function paramsOf(c: HubContext, at: number): Record<string, string> {
  const { routeIndex } = c.req;
  try {
    c.req.routeIndex = at;
    return c.req.param() as Record<string, string>;
  } finally {
    c.req.routeIndex = routeIndex;
  }
}

/**
 * The JSON body, read so that nobody after can tell: from Hono's cache when it
 * was already read, else from a clone (the write wrapper fingerprints the raw
 * body, `guarded-write.ts`). Throws for a body it does not read: the answer is
 * then `reader_failed`, never "no target named".
 */
async function bodyOf(c: HubContext): Promise<unknown> {
  const { raw } = c.req;
  if (Object.keys(c.req.bodyCache).length > 0) return c.req.json();
  if (!raw.body) return null;
  if (
    raw.bodyUsed ||
    !(c.req.header("content-type") ?? "").includes("json") ||
    !(Number(c.req.header("content-length")) <= MAX_BODY_BYTES)
  )
    throw new Error("door report: this body is not read");
  return raw.clone().json();
}

async function inputOf(
  c: HubContext,
  { door, at }: { door: ReportedDoor; at: number }
): Promise<unknown> {
  const params = paramsOf(c, at);
  const named: Record<string, unknown> = { ...c.req.query(), ...params };
  const { target } = door.rule;
  const needs = [
    "field" in target ? target.field : null,
    "kindField" in target ? target.kindField : null,
  ].filter((f): f is string => f !== null);
  if (needs.every((f) => f in named)) return named;
  const body = await bodyOf(c);
  return body && typeof body === "object" && !Array.isArray(body)
    ? { ...c.req.query(), ...body, ...params }
    : named;
}

function outcomeOf(c: HubContext): DoorOutcome {
  const status = c.finalized ? c.res.status : 404;
  if (status === 401 || status === 403) return "refused";
  if (status === 404) return "not found";
  return status < 400 ? "went through" : "failed";
}

export const doorReportHubMiddleware: MiddlewareHandler<{
  Variables: HubVariables;
}> = async (c: HubContext, next: Next) => {
  const userId = c.get("userId") as string | undefined;
  const ruled = userId ? ruledRoute(c) : null;
  if (!userId || !ruled) {
    await next();
    return;
  }
  await reportDoor(
    ruled.door,
    {
      userId,
      agentUserId: c.get("agentUserId"),
      apiKeyId: c.get("apiKeyId"),
      keyType: c.get("keyType"),
      keyWorkspaceId: c.get("keyWorkspaceId"),
      sessionId: c.get("sessionId"),
    },
    () => inputOf(c, ruled),
    next,
    () => outcomeOf(c)
  );
};
