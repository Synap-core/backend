/**
 * apps — the pod-admin door to a person's own Applications (App Connect v1).
 *
 * WHY tRPC AND NOT `/api/hub/apps`: `/api/hub` is the AGENT protocol and its
 * auth middleware reads `Authorization: Bearer` / `X-Session-Token` only — it
 * never reads the Kratos COOKIE a browser session holds. Pod Admin is a
 * cookie-authenticated human surface, so its door is tRPC (`apiKeys` is the
 * precedent). Reads/writes are SELF-SCOPED to `ctx.userId`, exactly like
 * `apiKeys.list` / `apiKeys.revoke`: a member sees and can only touch their
 * own apps.
 *
 * The external CLI/agent contract lives at `POST/GET/DELETE /api/hub/apps*`
 * (routers/hub-protocol/rest/apps.ts) — this router is the human UI half. Both
 * call the ONE service `services/app-connect.ts` (request access, issue key,
 * rename, revoke, remove) over the ONE write door `AppRepository`, so the two
 * can never disagree about what an app is or what revoke does.
 *
 * The `admin*` procedures are the pod admin's door to EVERY member's apps
 * (the console's Apps page): read any, and END any (revoke, remove for good)
 * through the same service with the owner floor lifted. Asking for access,
 * issuing a key and renaming stay the owner's.
 *
 * Pod apps (spec 17 PB4): `list` / `get` carry `pod_app` (domain, tier,
 * approval per space, write mode); `narrow` and `setWriteMode` are the
 * owner's; `adminPodApps` / `adminRevokeClient` / `adminPolicy` /
 * `adminSetPolicy` the pod admin's, never an agent's.
 *
 * Apps MADE on the pod (`madeOnPod`) are not this table: they are entities of
 * the system kind `app` (design 490b7334), read through the access layer.
 */

import { presenceInput } from "../utils/presence-input.js";
import {
  podAppApprovalId,
  podAppDecidesId,
  podAppTrustId,
  presenceProofSchema,
} from "@synap-core/types/presence";
import { APP_DECIDES_GROUPS, opensMore } from "@synap-core/types/app-decides";
import { assertPresenceForRequest } from "../services/presence/gate.js";
import { AppAccessInputSchema } from "../services/app-access-input.js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { db, AppRepository } from "@synap/database";
import {
  router,
  podAdminProcedure,
  protectedProcedure,
  credentialProcedure,
  requireFreshAuthentication,
} from "../trpc.js";
import {
  adminPodApps,
  adminRevokePodAppClient,
  issueKey,
  loadOwnedApp,
  narrowApp,
  podAppViews,
  registerApp,
  removeApp,
  renameApp,
  requestAccess,
  revokeApp,
  serializeApp,
  serializeAppsForAdmin,
  setAppRedirectUris,
  setAppSignInPolicy,
  setAppWriteMode,
  appAccessEditor,
  appSignIns,
  signOutAppBrowser,
  signOutAppEverywhere,
  updateAppAccess,
} from "../services/app-connect.js";
import {
  countLiveUnverifiedConnections,
  DECIDABLE_GROUPS,
  POD_APPS_MODES,
  readPodAppPolicy,
  revokePodApproval,
  setPodAppManagerMayRenew,
  setPodAppPolicy,
  type PodAppPolicy,
} from "../services/pod-app-policy.js";
import {
  approvePodAppFor,
  podApprovalsForAdmin,
  podTrustsForAdmin,
  readAppDecidesChange,
  setAppDecidesFor,
  trustPodAppFor,
  untrustPodAppFor,
  podApprovedApps,
} from "../services/pod-app-approval.js";
import { doorMeta } from "../access/door-rule.js";
import { isAgentCaller } from "../services/library/agent-door.js";
import { readMadeOnPod } from "../services/made-on-pod.js";
import { AccessContext } from "../access/index.js";
import { doorMeta } from "../access/door-rule.js";
import { isPodAdmin, isPodOwner } from "../utils/workspace-role.js";
import { managedRenewalFor } from "../services/pod-app-renewal.js";
import type { Context } from "../types/context.js";

const PublicId = z.string().min(1).max(200);

/** One (permission, space) pair of an approval, as the doors send it. */
const ApprovedPair = z.object({
  permission: z.string().min(1).max(120),
  // null: a pod-wide read (decision e1b59d38 "B"), narrowed like any pair.
  workspaceId: z.string().uuid().nullable(),
});

/**
 * The pod admin's policy doors are a PERSON's act: an agent's credential
 * acting for an admin is refused, as every app-lifecycle write refuses it.
 */
function refuseAgentCredential(ctx: Context, act: string): void {
  if (isAgentCaller({ agentUserId: ctx.agentUserId, keyType: ctx.keyType })) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `An agent credential cannot ${act} — sign in as a pod admin.`,
    });
  }
}

/** The pod admin's read of the policy: the mode, the approvals flagged, what stays live. */
async function adminPolicyView(policy: PodAppPolicy, viewerUserId: string) {
  return {
    ...policy,
    /** The owner's renewal switch: null unless the pod is managed and the viewer owns it. */
    managedRenewal:
      policy.managed && (await isPodOwner(viewerUserId))
        ? await managedRenewalFor(policy)
        : null,
    approved: await podApprovalsForAdmin(policy),
    trusted: await podTrustsForAdmin(policy),
    // The groups this pod can open inside a trusted app.
    decidableGroups: [...DECIDABLE_GROUPS],
    unverifiedLive: await countLiveUnverifiedConnections(),
  };
}

export const appsRouter = router({
  /**
   * The caller's own apps, each with the reach it may touch, any request
   * still waiting (`pending_request`) and its `keys` (what "Key expired" is
   * read from — batched, not one query per app). `includeRevoked` (default
   * false) is the human self-service opt-in: revoked apps render in their
   * "Removed" group instead of vanishing. An app removed for good is never
   * listed. The agent-facing `/api/hub/apps` list never opts in.
   */
  list: protectedProcedure
    .input(z.object({ includeRevoked: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const repo = new AppRepository(db);
      const rows = await repo.listForOwner(ctx.userId, {
        includeRevoked: input?.includeRevoked ?? false,
      });
      const keys = await repo.keysByApp(rows.map((r) => r.app.publicId));
      const pod = await podAppViews(rows, keys, ctx.userId);
      return rows.map((row) => ({
        ...serializeApp(row),
        keys: keys.get(row.app.publicId) ?? [],
        /** A pod app's domain, tier, approval and write mode; null otherwise. */
        pod_app: pod.get(row.app.publicId) ?? null,
      }));
    }),

  /**
   * Register an app for the caller — the HUMAN half of `POST /api/hub/apps`.
   *
   * IDEMPOTENT BY OWNER+NAME, exactly as `register` is: adding "My intake" twice
   * hands back the SAME app, same `public_id`, rather than a twin. An app's
   * stable id is the `client_id` its grants carry, so a second row would break
   * every key already issued. A previously revoked (or removed) app of that
   * name is revived.
   *
   * Asks the MINIMUM to exist — name, and whatever the person chose to say.
   * Reach is requested on the app's own page (`requestAccess`).
   */
  create: credentialProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(200),
        description: z.string().max(2000).nullish(),
        logoUrl: z.string().url().max(2000).nullish(),
        // The SYSTEM implements exactly one mode (`specific`).
        mode: z.literal("specific").nullish(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Fields the caller did NOT send stay `undefined` — `register` reads that
      // as "leave it alone", so re-adding an existing name cannot wipe the
      // description it already had. An agent principal / scoped key is
      // refused by the service (`assertOwnerCredential`), as every lifecycle
      // write is.
      return serializeApp(
        await registerApp({
          ownerUserId: ctx.userId,
          name: input.name,
          description: input.description ?? undefined,
          logoUrl: input.logoUrl ?? undefined,
          mode: input.mode ?? undefined,
        })
      );
    }),

  /** One of the caller's own apps, by public id, with its keys — floored on the owner. */
  get: protectedProcedure
    .input(z.object({ publicId: PublicId }))
    .query(async ({ ctx, input }) => {
      const found = await loadOwnedApp(input.publicId, ctx.userId);
      const keys = await new AppRepository(db).keysFor(found.app.publicId);
      const pod = await podAppViews(
        [found],
        new Map([[found.app.publicId, keys]]),
        ctx.userId
      );
      return {
        ...serializeApp(found),
        keys,
        pod_app: pod.get(found.app.publicId) ?? null,
      };
    }),

  /**
   * Ask for access on the app's behalf — files ONE `app/connect` proposal the
   * owner approves anywhere it shows (phone, Connected page, review link).
   */
  requestAccess: credentialProcedure
    .input(
      z.object({
        publicId: PublicId,
        requests: z
          .array(
            z.object({
              permission: z.string().min(1).max(120),
              workspaceId: z.string().uuid(),
            })
          )
          .min(1)
          .max(64),
      })
    )
    .mutation(({ ctx, input }) =>
      requestAccess({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
        requests: input.requests,
      })
    ),

  /**
   * Issue the app's key after approval ("Issue key" on its page, for apps
   * without the CLI). Rotates away any previous key. The plaintext is in this
   * response ONCE — it is stored nowhere and cannot be shown again.
   */
  issueKey: credentialProcedure
    .input(presenceInput)
    .input(z.object({ publicId: PublicId }))
    .mutation(({ ctx, input }) =>
      // An agent principal is refused by the service from the request's
      // ambient acting agent (entered at every key-auth door).
      issueKey({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
        via: "ui",
        presence: ctx.presencePass,
      })
    ),

  /** Rename an app. A name the caller already uses elsewhere is a CONFLICT. */
  rename: credentialProcedure
    .input(
      z.object({ publicId: PublicId, name: z.string().trim().min(1).max(200) })
    )
    .mutation(async ({ ctx, input }) =>
      serializeApp(
        await renameApp({
          publicId: input.publicId,
          ownerUserId: ctx.userId,
          name: input.name,
        })
      )
    ),

  /**
   * Narrow an app without a new consent (PB4): `approved` is what it KEEPS —
   * pairs of its current approval, at least one. Applies at once (it only
   * reduces access); a pod app's live token stops now and its next refresh
   * carries the narrower reach.
   */
  narrow: credentialProcedure
    .input(
      z.object({
        publicId: PublicId,
        approved: z.array(ApprovedPair).min(1).max(64),
      })
    )
    .mutation(async ({ ctx, input }) =>
      serializeApp(
        await narrowApp({
          publicId: input.publicId,
          ownerUserId: ctx.userId,
          approved: input.approved,
          actorAgentUserId: ctx.agentUserId,
          actorKeyType: ctx.keyType,
        })
      )
    ),

  /**
   * The app page's access editor (W3d, contract be6caecc): what the app
   * asked, the places the person may give per tier, what it holds now, and
   * why it asks again. Names everywhere.
   */
  accessOffer: protectedProcedure
    .input(z.object({ publicId: PublicId }))
    .query(({ ctx, input }) =>
      appAccessEditor({ publicId: input.publicId, ownerUserId: ctx.userId })
    ),

  /**
   * The app page edits a pod app's access (W3d): an AppAccess v2, checked
   * like the consent's Allow. Q2: it may widen within what the app asked,
   * never beyond. The live token stops at once; the next carries the new
   * access. The owner's own act, with proof of presence.
   */
  updateAccess: credentialProcedure
    .input(presenceInput)
    .input(z.object({ publicId: PublicId, access: AppAccessInputSchema }))
    .mutation(async ({ ctx, input }) =>
      serializeApp(
        await updateAppAccess({
          publicId: input.publicId,
          ownerUserId: ctx.userId,
          access: input.access,
          actorAgentUserId: ctx.agentUserId,
          actorKeyType: ctx.keyType,
          presence: ctx.presencePass,
        })
      )
    ),

  /**
   * "Sign in with Synap": replace where a person's sign-in code for this app
   * may be delivered (exact match; `[]` = the app signs no one in). Owner only.
   */
  setRedirectUris: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        publicId: PublicId,
        redirectUris: z.array(z.string().min(1).max(2048)).max(8),
      })
    )
    .mutation(async ({ ctx, input }) =>
      serializeApp(
        await setAppRedirectUris({
          publicId: input.publicId,
          ownerUserId: ctx.userId,
          redirectUris: input.redirectUris,
          // Same credential facts the Hub door passes (PR #29 L3).
          actorAgentUserId: ctx.agentUserId,
          actorKeyType: ctx.keyType,
          presence: ctx.presencePass,
        })
      )
    ),

  /**
   * The per-app "apply automatically" switch (F6): ON = the app's changes
   * follow the pod's default, OFF = every change asks first (where every
   * connection starts). The owner's own act; an agent is refused.
   */
  setWriteMode: credentialProcedure
    .input(presenceInput)
    .input(z.object({ publicId: PublicId, applyAutomatically: z.boolean() }))
    .mutation(({ ctx, input }) =>
      setAppWriteMode({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
        applyAutomatically: input.applyAutomatically,
        actorAgentUserId: ctx.agentUserId,
        actorKeyType: ctx.keyType,
        presence: ctx.presencePass,
      })
    ),

  /**
   * "Sign in with Synap": may a person signed in to this app approve its OWN
   * agent's proposals from inside it (default true)? Owner only.
   */
  setSignInPolicy: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        publicId: PublicId,
        personMayDecideOwnAgentProposals: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      serializeApp(
        await setAppSignInPolicy({
          publicId: input.publicId,
          ownerUserId: ctx.userId,
          personMayDecideOwnAgentProposals:
            input.personMayDecideOwnAgentProposals,
          actorAgentUserId: ctx.agentUserId,
          actorKeyType: ctx.keyType,
        })
      )
    ),

  /**
   * The browsers signed in to a pod app (0592), the most recently active
   * first. Signing in on one more browser ends none of the others, so this is
   * where a person sees a sign-in that is not theirs. The owner's own app only.
   */
  signIns: protectedProcedure
    .input(z.object({ publicId: PublicId }))
    .query(({ ctx, input }) =>
      appSignIns({ publicId: input.publicId, ownerUserId: ctx.userId })
    ),

  /** Sign ONE browser out of a pod app: the app and the others stay. */
  signOutBrowser: credentialProcedure
    .input(z.object({ publicId: PublicId, signInId: z.string().uuid() }))
    .mutation(({ ctx, input }) =>
      signOutAppBrowser({
        publicId: input.publicId,
        signInId: input.signInId,
        ownerUserId: ctx.userId,
        actorAgentUserId: ctx.agentUserId,
        actorKeyType: ctx.keyType,
      })
    ),

  /** Sign EVERY browser out of a pod app; what it may do is kept. */
  signOutEverywhere: credentialProcedure
    .input(z.object({ publicId: PublicId }))
    .mutation(({ ctx, input }) =>
      signOutAppEverywhere({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
        actorAgentUserId: ctx.agentUserId,
        actorKeyType: ctx.keyType,
      })
    ),

  /**
   * Revoke an app: revoke its keys and their grants, then soft-revoke the app.
   * Its history is kept.
   */
  revoke: credentialProcedure
    .input(z.object({ publicId: PublicId }))
    .mutation(async ({ ctx, input }) => {
      const { publicId } = await revokeApp({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
      });
      return { revoked: true, publicId };
    }),

  /**
   * "Remove for good": hide a REVOKED app from every listing. Soft — its row
   * and events stay. A live app answers CONFLICT (revoke it first).
   */
  remove: credentialProcedure
    .input(z.object({ publicId: PublicId }))
    .mutation(async ({ ctx, input }) => {
      const { publicId } = await removeApp({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
      });
      return { removed: true, publicId };
    }),

  // ── Pod admin: every member's apps (the console's Apps page) ──────────────

  /**
   * EVERY app on the pod, whoever owns it — the console inventory. Pod admin
   * only; the self-scoped `list` above stays the member's own door. Each row
   * is the owner's wire row plus its keys, its owner and the names of the
   * spaces it reaches (`serializeAppsForAdmin`). Revoked apps are included
   * by default so an admin can remove them for good; removed apps never are.
   */
  adminList: podAdminProcedure
    .input(z.object({ includeRevoked: z.boolean().optional() }).optional())
    .query(async ({ input }) =>
      serializeAppsForAdmin(
        await new AppRepository(db).listAll({
          includeRevoked: input?.includeRevoked ?? true,
        })
      )
    ),

  /** One app by public id, whoever owns it — the console's app page. */
  adminGet: podAdminProcedure
    .input(z.object({ publicId: PublicId }))
    .query(async ({ input }) => {
      const found = await new AppRepository(db).getByPublicId(input.publicId);
      if (!found) {
        throw new TRPCError({ code: "NOT_FOUND", message: "App not found" });
      }
      const [row] = await serializeAppsForAdmin([found]);
      return row!;
    }),

  /**
   * Revoke anyone's app — the SAME service as `revoke`, with the owner floor
   * lifted (`podAdmin`). The event names the admin who did it.
   */
  adminRevoke: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(z.object({ publicId: PublicId }))
    .mutation(async ({ ctx, input }) => {
      const { publicId } = await revokeApp({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
        podAdmin: true,
      });
      return { revoked: true, publicId };
    }),

  /** Remove anyone's REVOKED app for good — the same service as `remove`. */
  adminRemove: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(z.object({ publicId: PublicId }))
    .mutation(async ({ ctx, input }) => {
      const { publicId } = await removeApp({
        publicId: input.publicId,
        ownerUserId: ctx.userId,
        podAdmin: true,
      });
      return { removed: true, publicId };
    }),

  // ── Pod admin: pod apps across members + the policy (spec 17 PB4) ─────────

  /**
   * Every member's pod app connections, grouped by app ("Content Studio —
   * 3 members"). One member's connection opens through `adminGet` and ends
   * through `adminRevoke`; `adminRevokeClient` ends the app for everyone.
   */
  adminPodApps: podAdminProcedure.query(({ ctx }) => {
    refuseAgentCredential(ctx, "read every member's apps");
    return adminPodApps(ctx.userId);
  }),

  /** End one pod app for EVERY member (each through `revokeApp`). */
  adminRevokeClient: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(z.object({ clientId: z.string().url().max(512) }))
    .mutation(({ ctx, input }) =>
      adminRevokePodAppClient({
        oauthClientId: input.clientId,
        adminUserId: ctx.userId,
        actorAgentUserId: ctx.agentUserId,
        actorKeyType: ctx.keyType,
      })
    ),

  /**
   * The pod's pod-app policy: which apps members may connect (`mode`: all,
   * synap_only, approved_only; decision 15a58e96), the apps approved for the
   * whole pod (each flagged `lapsed` when its document changed since), and
   * `allowUnverified` (F4, `mode === "all"`) for an older screen.
   * `unverifiedLive` counts the connections apps that are not Synap apps
   * hold now — a mode gates NEW connections only.
   */
  adminPolicy: podAdminProcedure.query(async ({ ctx }) => {
    refuseAgentCredential(ctx, "read the pod's app policy");
    return adminPolicyView(await readPodAppPolicy(), ctx.userId);
  }),

  /** Set the mode (or, from an older screen, the F4 switch). */
  adminSetPolicy: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.union([
        z.object({ mode: z.enum(POD_APPS_MODES) }),
        z.object({ allowUnverified: z.boolean() }),
      ])
    )
    .mutation(async ({ ctx, input }) => {
      refuseAgentCredential(ctx, "change the pod's app policy");
      return adminPolicyView(
        await setPodAppPolicy({ ...input, changedBy: ctx.userId }),
        ctx.userId
      );
    }),

  /**
   * Approve an app for the WHOLE pod (decision 15a58e96): every member then
   * connects it with no consent screen, within what it may do here, in
   * their own spaces. Named by its client id (from a member's connection, or
   * typed) or by the host it redirects to (an AI client that registers
   * itself, such as claude.ai). Its document is read again now: the approval
   * holds for that document only. A person's act, freshly signed in, with
   * a proof of presence for this approval (`pod_app_approval`).
   */
  adminApprovePodApp: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        clientId: z.string().min(1).max(512).optional(),
        redirectHost: z.string().min(1).max(260).optional(),
        // Narrows what it may do; omitted = everything it declares.
        permissions: z.array(z.string().min(1).max(200)).max(256).optional(),
        /**
         * Proof of presence (W3) for THIS approval (`pod_app_approval`,
         * `podAppApprovalId`): every member then connects the app with no
         * screen and no proof of their own, so the proof their consent would
         * have asked is asked here, once.
         */
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      refuseAgentCredential(ctx, "approve an app for the pod");
      const { presence, ...approval } = input;
      await assertPresenceForRequest({
        userId: ctx.userId,
        kind: "pod_app_approval",
        id: await podAppApprovalId(approval),
        proof: presence ?? null,
        door: "trpc.apps.adminApprovePodApp",
      });
      return adminPolicyView(
        await approvePodAppFor({ ...approval, adminUserId: ctx.userId }),
        ctx.userId
      );
    }),

  /**
   * Mark an app trusted (founder, 20 Dec 2026): it may open the pod's confirm
   * sheet and hear the person's answer. It acts as the person already; trust
   * never gives it approve, which only the person's own tap holds. For the
   * document it serves now: a changed document ends it. A person's act,
   * freshly signed in, with a proof of presence for this app
   * (`pod_app_trust`).
   */
  adminTrustApp: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        clientId: z.string().min(1).max(512),
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      refuseAgentCredential(ctx, "trust an app");
      await assertPresenceForRequest({
        userId: ctx.userId,
        kind: "pod_app_trust",
        id: await podAppTrustId(input.clientId),
        proof: input.presence ?? null,
        door: "trpc.apps.adminTrustApp",
      });
      return adminPolicyView(
        await trustPodAppFor({
          clientId: input.clientId,
          adminUserId: ctx.userId,
        }),
        ctx.userId
      );
    }),

  /**
   * Choose what people may approve inside one trusted app (founder, 1 Jan
   * 2027): the groups of `APP_DECIDES_GROUPS`, of which this pod opens
   * `decidableGroups`. Everything else is approved on the pod's page. Refused
   * while the app is not trusted now. A person's act, freshly signed in; adding
   * sends or deletions (`opensMore`) also takes a proof of presence for this
   * exact choice (`pod_app_decides`), closing takes none.
   */
  adminSetAppDecides: podAdminProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .use(requireFreshAuthentication)
    .input(
      z.object({
        clientId: z.string().min(1).max(512),
        /** The choice the person was shown: refused when it is no longer the one held. */
        from: z.array(z.enum(APP_DECIDES_GROUPS)).max(20),
        decides: z.array(z.enum(APP_DECIDES_GROUPS)).max(20),
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      refuseAgentCredential(ctx, "choose what is approved inside an app");
      const change = await readAppDecidesChange(input);
      if (opensMore(change.current, change.next)) {
        await assertPresenceForRequest({
          userId: ctx.userId,
          kind: "pod_app_decides",
          id: await podAppDecidesId({
            clientId: change.clientId,
            documentSha256: change.documentSha256,
            decides: change.next,
          }),
          proof: input.presence ?? null,
          door: "trpc.apps.adminSetAppDecides",
        });
      }
      return adminPolicyView(
        await setAppDecidesFor({ change, adminUserId: ctx.userId })
      );
    }),

  /** End an app's trust at once (nothing is asked: taking trust away). */
  adminUntrustApp: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(z.object({ clientId: z.string().min(1).max(512) }))
    .mutation(async ({ ctx, input }) => {
      refuseAgentCredential(ctx, "end an app's trust");
      return adminPolicyView(
        await untrustPodAppFor({
          clientId: input.clientId,
          adminUserId: ctx.userId,
        }),
        ctx.userId
      );
    }),

  /**
   * End an app's pod approval. Members who connected it keep their own
   * connection (end it with `adminRevokeClient`); new members see the
   * consent screen, or under `approved_only` cannot connect it.
   */
  adminRevokePodApproval: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        clientId: z.string().min(1).max(512).optional(),
        redirectHost: z.string().min(1).max(260).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      refuseAgentCredential(ctx, "end an app's approval for the pod");
      const { removed, policy } = await revokePodApproval({
        ...input,
        changedBy: ctx.userId,
      });
      if (!removed) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This app is not approved for the pod.",
        });
      }
      return adminPolicyView(policy, ctx.userId);
    }),

  /**
   * A managed pod's OWNER (not only an admin) decides whether its manager
   * may renew the apps already approved. A person's act, freshly signed in.
   */
  setManagerMayRenew: podAdminProcedure
    .meta(doorMeta({ class: "person-only", target: { on: "pod" } }))
    .use(requireFreshAuthentication)
    .input(z.object({ allowed: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      refuseAgentCredential(ctx, "change who may renew apps");
      if (!(await isPodOwner(ctx.userId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the pod's owner can change this.",
        });
      }
      return adminPolicyView(
        await setPodAppManagerMayRenew({
          allowed: input.allowed,
          changedBy: ctx.userId,
        }),
        ctx.userId
      );
    }),

  /**
   * "Apps your company uses": the apps a pod admin approved for the whole
   * pod, for every member: name, domain, what each may do and its link.
   * Never anyone's connections (those are `adminPodApps`, admin only).
   */
  podApproved: protectedProcedure.query(() => podApprovedApps()),

  /**
   * "Made on your pod" (pod admin › Apps): the app RECORDS (system kind `app`),
   * the published sites no record names yet, and the reader's own connections
   * they may record as made by them (`claimable`), each section failing on its
   * own (`services/made-on-pod.ts`). `mine` marks what the reader made. Every member reads what the access layer
   * lets them read; a pod admin, as a person, reads all (decision 58ced0a0).
   */
  madeOnPod: protectedProcedure.query(async ({ ctx }) => {
    const asPerson = !isAgentCaller({
      agentUserId: ctx.agentUserId,
      keyType: ctx.keyType,
    });
    return readMadeOnPod({
      access: AccessContext.from(ctx),
      podAdmin: asPerson && (await isPodAdmin(ctx.userId)),
      personUserId: asPerson ? ctx.userId : null,
    });
  }),
});
