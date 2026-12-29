/**
 * Hub Protocol REST — users
 */

import { z } from "@hono/zod-openapi";
import { db, users, inArray } from "@synap/database";

import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { isAgentCaller } from "../../../services/library/agent-door.js";
import {
  homeSeenFutureRefusal,
  markHomeSeen,
  readHomeSeenAt,
} from "../../../services/preferences/home-seen.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { hasScope, readJsonBody, type HubHono } from "./_shared.js";

const SeenSchema = z.object({
  /** ISO time the person last looked; null = never stamped. */
  seenAt: z.string().nullable(),
});
const SetSeenBodySchema = z.object({
  /** ISO time to stamp; default now. Never later than now (small clock skew), never moves the marker back. */
  at: z.string().datetime({ offset: true }).optional(),
});

export function registerUsersRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/users/me",
    tags: ["Users"],
    summary: "Echo the authenticated identity",
    description: "Used by the CLI and external agents to verify their API key.",
    responses: {
      200: {
        description: "Identity",
        schema: z.object({
          id: z.string(),
          scopes: z.array(z.string()),
          /** Server-derived credential posture; never accepted from the caller. */
          isAgent: z.boolean(),
          /**
           * Who HOLDS the key (`id` above is the human it acts for): an agent
           * reads its own id here, and the computer it runs on. Null for a
           * caller that is not an API key (a person's session, the IS's
           * delegation).
           */
          principal: z
            .object({
              id: z.string(),
              kind: z.enum(["human", "agent", "machine", "app", "service"]),
              name: z.string().nullable(),
              /** The computer it runs on (itself for a computer); null = no computer. */
              hostUserId: z.string().nullable(),
              hostName: z.string().nullable(),
            })
            .nullable(),
        }),
      },
      401: { description: "Unauthorized" },
    },
  });

  /**
   * GET /users/me — return the authenticated agent/user identity.
   * Used by the CLI and external agents to verify their API key.
   */
  // No hub-protocol scope check, unlike its siblings (audit 2026-10-28 F8,
  // kept on purpose): it answers only the calling credential's own id, scopes
  // and posture, and it is how a client classifies ANY key it holds
  // (synap-cli `credential-class.ts`), including one with no hub scope.
  app.get("/users/me", async (c) => {
    const userId = c.get("userId") as string | undefined;
    const scopes = c.get("scopes") as string[] | undefined;
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    // `agentUserId` is established only by Hub auth middleware after it resolves
    // the bearer key. It is deliberately not a query/body field, so an external
    // client cannot forge agent posture to unlock AI-write surfaces.
    const held = c.get("keyPrincipal");
    const names = held
      ? new Map(
          (
            await db
              .select({ id: users.id, name: users.name })
              .from(users)
              .where(
                inArray(
                  users.id,
                  held.hostUserId ? [held.id, held.hostUserId] : [held.id]
                )
              )
          ).map((r) => [r.id, r.name])
        )
      : null;
    return c.json({
      id: userId,
      scopes: scopes ?? [],
      isAgent: Boolean(c.get("agentUserId")),
      principal:
        held && names
          ? {
              ...held,
              name: names.get(held.id) ?? null,
              hostName: held.hostUserId
                ? (names.get(held.hostUserId) ?? null)
                : null,
            }
          : null,
    });
  });

  registerOpenApi(app, {
    method: "get",
    path: "/users/me/seen",
    tags: ["Users"],
    summary: "When the person last looked",
    description:
      'The person\'s ONE "last seen" marker (`seenAt`, null = never stamped), the same stamp pod admin\'s Home reads, so "what moved since you left" follows the person across devices. A scoped key (an app signed in as you) needs `preference.read`.',
    responses: {
      200: { description: "The marker", schema: SeenSchema },
      403: {
        description: "No hub-protocol.read, or no preference.read",
        schema: ErrorSchema,
      },
    },
  });

  /** GET /users/me/seen: the person's marker (fence: `PERSON("preference")`). */
  app.get("/users/me/seen", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    return c.json({ seenAt: await readHomeSeenAt(userId) });
  });

  registerOpenApi(app, {
    method: "put",
    path: "/users/me/seen",
    tags: ["Users"],
    summary: "Mark that the person has looked",
    description:
      "Sets the person's ONE \"last seen\" marker to `at` (default now), the stamp pod admin's Home shares. A time more than a few minutes in the future is refused (400), and the marker never moves backwards: the later of the stored and the given time is kept, and returned. A PERSON's act only: an agent key is refused `PERSON_ONLY` (an agent marking you as having looked would hide what moved from you). A scoped key (an app signed in as you) needs `preference.update`.",
    request: { body: SetSeenBodySchema },
    responses: {
      200: { description: "The marker now stored", schema: SeenSchema },
      400: {
        description: "Invalid body or `at` in the future",
        schema: ErrorSchema,
      },
      403: {
        description:
          "PERSON_ONLY (agent key) or GRANT_DENIED (no preference.update)",
        schema: ErrorSchema,
      },
    },
  });

  /** PUT /users/me/seen: the same write as tRPC `preferences.markHomeSeen`. */
  app.put("/users/me/seen", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    if (
      isAgentCaller({
        agentUserId: c.get("agentUserId") as string | undefined,
        keyType: c.get("keyType") as string | undefined,
      })
    ) {
      return c.json(
        {
          error:
            "Only a person can mark that they have looked: an agent key cannot, it would hide from you what moved.",
          code: "PERSON_ONLY",
          reasonCode: "PERSON_ONLY",
        },
        403
      );
    }
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = SetSeenBodySchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    const at = parsed.data.at ? new Date(parsed.data.at) : new Date();
    const future = homeSeenFutureRefusal(at);
    if (future) return c.json({ error: future, code: "AT_IN_FUTURE" }, 400);
    // A key bounded by a grant needs `preference.update`. The marker is the
    // person's own: no space holds it, and an app's grant is always pinned to
    // spaces, so the permission is asked BY NAME (`namedPermission`, as
    // `package.install`): held in any space it is pinned to, never by a bare `*`.
    const denial = await grantWriteDenial({
      subjectType: "preference",
      action: "update",
      namedPermission: {
        subject: "preference",
        action: "update",
        workspaceId: null,
      },
    });
    if (denial) {
      return c.json(
        { error: denial, code: "GRANT_DENIED", reasonCode: "GRANT_DENIED" },
        403
      );
    }
    return c.json({ seenAt: await markHomeSeen(userId, at) });
  });
}
