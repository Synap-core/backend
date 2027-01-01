/**
 * Shares Router — the owner's sharing doors.
 *
 * Every rule lives in `services/sharing/share-service.ts` (the same core the Hub
 * REST `/shares` routes, the `relations.exposeToAnchor` alias and the
 * `share/create` approval executor call). This router only maps the tRPC
 * context to a {@link ShareActor} and validates input.
 *
 * Procedures:
 *   - share        expose a record to a project's guests, or share it by LINK.
 *                  Human owner: direct (a new link's token is returned ONCE).
 *                  Agent: always a proposal (ADMIN floor, no rule widens it).
 *                  With `inviteEmail` (audience guest): also invite ONE
 *                  person by email (a project invite, emailed; its link's
 *                  token returned ONCE to a signed-in owner, so it can be
 *                  copied when no email went).
 *   - unshare      stop sharing a record with a project (exposure removed, its
 *                  live links revoked). Direct for everyone.
 *   - revokeLink   revoke one link, permanently. Direct for everyone. The
 *                  guests who joined THROUGH IT are removed too unless
 *                  `removeGuests: false` (default true); guests added any
 *                  other way are never touched.
 *   - removeGuest  remove one person from a project, directly and for good
 *                  (anchor owner / workspace owner or admin): a GUEST seat
 *                  (`userId`, and their open invites to it), or an open
 *                  person invite (`inviteId`).
 *   - listShares   exposures + links of a record, or of an anchor project. Capped.
 *                  An anchor listing also names its `people` (guest seats
 *                  and open invites) to the anchor's owner/admin only.
 *   - rotateLink   mint a link's secret (human only), returned ONCE.
 *   - redeemLink   a signed-in person joins the link's project as a GUEST.
 *   - getPolicy / setPolicy   the workspace's exposure policy (owner only;
 *                  setPolicy is human only — agents have no policy door).
 *                  Tightening it never retracts what is already shared:
 *                  `policyChangeEffect` says so for the surface to show.
 *   - getPublicDoors / setPublicDoors   do this workspace's public pages
 *                  and forms answer at all (owner only; set is human only).
 *                  OFF by default on a pod whose visitors share one client
 *                  IP (`services/sharing/public-doors-switch.ts`).
 *   - publish      put a record on the public web (`publish-service.ts`):
 *                  snapshot of the policy's allowlisted fields + pinned
 *                  checkpoint, addressed by a token shown ONCE. Human owner:
 *                  direct. Agent: always a proposal (same ADMIN-floored door).
 *   - unpublish    take it off again (back to draft, same URL on republish).
 *                  Direct for everyone; never un-revokes.
 *   - publicCopy   the record's public copy as the Share popover reads it
 *                  (`services/sharing/public-copy.ts`): may this person
 *                  publish one, is one live and since when, may they allow
 *                  public copies in the space. Never a token.
 *   - publicLink   the live public link itself, to copy it again: a signed-in
 *                  person who may stop it, never a key or an agent; on a
 *                  Synap app, one who signed in minutes ago
 *                  (`services/sharing/public-link.ts`). In no other answer.
 *   - sharedNow    is a document shared by a public link, and with how many
 *                  people: what its Share button shows
 *                  (`services/sharing/shared-now.ts`).
 *   - revokePublication  kill a record's public url for good: revoked
 *                  + frozen by the 0276 trigger; publishing again mints a NEW
 *                  url. Direct for everyone, agents included.
 *   - sharePage    share ONE VERSION of a made page with ONE PERSON by email
 *                  (`services/sharing/page-share.ts`): a frozen copy only
 *                  they open, once signed in. Owner of the page or an admin
 *                  of its space: direct (the invite link's token ONCE).
 *                  Agent: always a proposal.
 *   - updatePage   send them another version (same gate as sharePage).
 *   - unsharePage  stop, permanently (a page, or a copy of a view). Direct for
 *                  everyone.
 *   - openPage     the read, for the person it was shared with and nobody
 *                  else; every miss is one NOT_FOUND. Never an id.
 *   - viewPerson   what sharing a VIEW with an address does, read before it is
 *                  done (`services/sharing/view-copy.ts`): live for somebody
 *                  on this pod, else a copy, and what the copy would hold.
 *   - shareViewCopy  send the view's rows as they are now to somebody who is
 *                  not on this pod (same gate as sharePage); again = replace.
 *   - listViewCopies  who holds a copy of a view. Signed-in owner/admin only.
 *   - listLooseViewCopies  the copies people sent of views in no space, for
 *                  the pod's owner to stop (`unsharePage`).
 *   - listPageShares  who a page is shared with by name, and its newest
 *                  version (the one to send). Signed-in owner/admin only.
 *   - configureSite / publishSite / rotateSiteToken / unpublishSite /
 *     revokeSite / siteStatus   a published PROJECT is a site
 *                  (`services/sharing/site-service.ts`): configure = owner
 *                  direct, agent one proposal (no token on approval); go live
 *                  and rotate mint the site token, human only, shown ONCE;
 *                  unpublish / revoke are direct for everyone (revoke also
 *                  revokes every member row, in one transaction).
 *   - publishToSite  publish records INTO a site (batch ≤ 200, C1b): human
 *                  owner direct; agent ONE proposal for the whole batch;
 *                  refused records are reported per record.
 *   - unpublishFromSite  take records off one site (or, no ids, the whole
 *                  site back to draft). Direct for everyone.
 */

import { z } from "zod";
import { router, protectedProcedure, credentialProcedure } from "../trpc.js";
import { doorMeta } from "../access/door-rule.js";
import {
  getExposurePolicy,
  getPublicDoors,
  listShares,
  redeemLink,
  removeGuest,
  revokeLink,
  rotateLink,
  setExposurePolicy,
  setPublicDoors,
  shareResource,
  unshareResource,
  SHARE_AUDIENCES,
  type ShareActor,
} from "../services/sharing/share-service.js";
import {
  ExposurePolicyInputSchema,
  POLICY_CHANGE_EFFECT,
  SHARE_KINDS,
} from "../services/sharing/exposure-policy.js";
import { registerShareExecutors } from "../services/sharing/share-executors.js";
import { publicCopyStatus } from "../services/sharing/public-copy.js";
import { publicLink } from "../services/sharing/public-link.js";
import { sharedNow } from "../services/sharing/shared-now.js";
import { pageSending } from "../services/sharing/page-sending.js";
import {
  configureSite,
  publishSite,
  publishToSite,
  revokeSite,
  rotateSiteToken,
  siteStatus,
  SITE_PUBLISH_MAX_RECORDS,
  unpublishFromSite,
  unpublishSite,
} from "../services/sharing/site-service.js";
import {
  CHART_MODES,
  publishChartsToSite,
  SITE_PUBLISH_MAX_CHARTS,
  unpublishChartsFromSite,
} from "../services/sharing/site-charts.js";
import {
  listPageShares,
  openSharedPage,
  sharePageWithPerson,
  unsharePage,
  updatePageShare,
} from "../services/sharing/page-share.js";
import {
  listLooseViewCopies,
  listViewCopies,
  openViewCopy,
  shareViewWithPerson,
  viewPersonStanding,
} from "../services/sharing/view-copy.js";
import {
  publishResource,
  revokePublication,
  unpublishResource,
} from "../services/sharing/publish-service.js";

// The approval half of `share/create` — registered with this router's module so
// the approve path (same process, `root.ts` mounts this router) always has it.
registerShareExecutors();

const Uuid = z.string().uuid();
const CopyColumns = z.array(z.string().min(1).max(200)).min(1).max(200);
const PageFingerprint = z.string().min(1).max(128);
const Kind = z.enum(SHARE_KINDS);
const SiteRecordIds = z.array(Uuid).min(1).max(SITE_PUBLISH_MAX_RECORDS);
// One page of a status read's `members` (the service clamps `limit`).
const SiteMembersPage = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.number().int().min(1).optional(),
});

/** The share door's actor, from the authenticated tRPC context. */
export function shareActorFromCtx(ctx: {
  userId: string;
  agentUserId?: string | null;
  source?: string | null;
  keyType?: string | null;
}): ShareActor {
  return {
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    source: ctx.source ?? null,
    keyType: ctx.keyType ?? null,
  };
}

export const sharesRouter = router({
  share: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", kindField: "resourceType", field: "resourceId" },
      })
    )
    .input(
      z.object({
        resourceType: Kind,
        resourceId: Uuid,
        anchorProjectId: Uuid.optional(),
        audience: z.enum(SHARE_AUDIENCES),
        expiresAt: z.coerce.date().optional(),
        inviteEmail: z.string().trim().email().max(320).optional(),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      shareResource(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        {
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          anchorProjectId: input.anchorProjectId,
          audience: input.audience,
          expiresAt: input.expiresAt ?? null,
          inviteEmail: input.inviteEmail ?? null,
        }
      )
    ),

  unshare: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", kindField: "resourceType", field: "resourceId" },
      })
    )
    .input(
      z.object({
        resourceType: Kind,
        resourceId: Uuid,
        anchorProjectId: Uuid.optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      unshareResource(shareActorFromCtx(ctx), input)
    ),

  revokeLink: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "shareId" },
      })
    )
    .input(z.object({ shareId: Uuid, removeGuests: z.boolean().optional() }))
    .mutation(({ input, ctx }) =>
      revokeLink(shareActorFromCtx(ctx), input.shareId, {
        // The default lives in the core (`revokeLink`): undefined = remove.
        removeGuests: input.removeGuests,
      })
    ),

  removeGuest: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "projects", field: "projectId" },
      })
    )
    .input(
      z
        .object({
          projectId: Uuid,
          userId: z.string().min(1).max(200).optional(),
          inviteId: Uuid.optional(),
        })
        .refine((v) => !v.userId !== !v.inviteId, {
          message: "Pass exactly one of userId or inviteId.",
        })
    )
    .mutation(({ input, ctx }) => removeGuest(shareActorFromCtx(ctx), input)),

  listShares: protectedProcedure
    .input(
      z.union([
        z.object({ resourceType: Kind, resourceId: Uuid }),
        z.object({ anchorProjectId: Uuid }),
      ])
    )
    .query(({ input, ctx }) => listShares(shareActorFromCtx(ctx), input)),

  rotateLink: credentialProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "shareId" },
      })
    )
    .input(z.object({ shareId: Uuid }))
    .mutation(({ input, ctx }) =>
      rotateLink(shareActorFromCtx(ctx), input.shareId)
    ),

  // `token` is the input key the tRPC audit middleware redacts.
  redeemLink: protectedProcedure
    .input(z.object({ token: z.string().min(1).max(256) }))
    .mutation(({ input, ctx }) =>
      redeemLink(shareActorFromCtx(ctx), input.token)
    ),

  publish: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", kindField: "resourceType", field: "resourceId" },
      })
    )
    .input(
      z.object({
        resourceType: Kind,
        resourceId: Uuid,
        // A web page: what was shown (`pageSending`), refused when it moved.
        shown: z
          .object({ versionId: Uuid, pageFingerprint: PageFingerprint })
          .optional(),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      publishResource(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        {
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          shown: input.shown,
        }
      )
    ),

  unpublish: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", kindField: "resourceType", field: "resourceId" },
      })
    )
    .input(z.object({ resourceType: Kind, resourceId: Uuid }))
    .mutation(({ input, ctx }) =>
      unpublishResource(shareActorFromCtx(ctx), input)
    ),

  publicCopy: protectedProcedure
    .input(z.object({ resourceType: Kind, resourceId: Uuid }))
    .query(({ input, ctx }) => publicCopyStatus(shareActorFromCtx(ctx), input)),

  // The link is a secret: on a Synap app it asks for a recent sign-in, as
  // publish and rotateLink do. A browser session is asked nothing more.
  publicLink: credentialProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", kindField: "resourceType", field: "resourceId" },
      })
    )
    .input(z.object({ resourceType: Kind, resourceId: Uuid }))
    .query(({ input, ctx }) => publicLink(shareActorFromCtx(ctx), input)),

  sharedNow: protectedProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "documents", field: "documentId" },
      })
    )
    .input(z.object({ documentId: Uuid }))
    .query(({ input, ctx }) =>
      sharedNow(shareActorFromCtx(ctx), input.documentId)
    ),

  revokePublication: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", kindField: "resourceType", field: "resourceId" },
      })
    )
    .input(z.object({ resourceType: Kind, resourceId: Uuid }))
    .mutation(({ input, ctx }) =>
      revokePublication(shareActorFromCtx(ctx), input)
    ),

  sharePage: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "documents", field: "documentId" },
      })
    )
    .input(
      z.object({
        documentId: Uuid,
        // The version previewed (`listPageShares.latestVersion.id`).
        versionId: Uuid,
        email: z.string().trim().email().max(320),
        // What was shown (`pageSending`): refused when it moved since.
        pageFingerprint: PageFingerprint.optional(),
        // Absent = no expiry (it clears one set before).
        expiresAt: z.coerce.date().nullable().optional(),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      sharePageWithPerson(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        {
          documentId: input.documentId,
          versionId: input.versionId,
          pageFingerprint: input.pageFingerprint,
          email: input.email,
          expiresAt: input.expiresAt ?? null,
        }
      )
    ),

  updatePage: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "shareId" },
      })
    )
    .input(
      z.object({
        shareId: Uuid,
        versionId: Uuid,
        pageFingerprint: PageFingerprint.optional(),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      updatePageShare(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        {
          shareId: input.shareId,
          versionId: input.versionId,
          pageFingerprint: input.pageFingerprint,
        }
      )
    ),

  unsharePage: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "shareId" },
      })
    )
    .input(z.object({ shareId: Uuid }))
    .mutation(({ input, ctx }) =>
      unsharePage(shareActorFromCtx(ctx), input.shareId)
    ),

  openPage: protectedProcedure
    .input(z.object({ shareId: Uuid, locale: z.enum(["en", "fr"]).optional() }))
    .query(async ({ input, ctx }) => {
      const actor = shareActorFromCtx(ctx);
      return (
        (await openViewCopy(actor, input.shareId, input.locale ?? "en")) ??
        (await openSharedPage(actor, input.shareId))
      );
    }),

  viewPerson: protectedProcedure
    .input(
      z.object({ viewId: Uuid, email: z.string().trim().email().max(320) })
    )
    .query(({ input, ctx }) =>
      viewPersonStanding(shareActorFromCtx(ctx), input)
    ),

  shareViewCopy: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "views", field: "viewId" },
      })
    )
    .input(
      z.object({
        viewId: Uuid,
        email: z.string().trim().email().max(320),
        // The columns shown to the sharer (`viewPerson.copy.columns[].key`).
        columns: CopyColumns,
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      shareViewWithPerson(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        { viewId: input.viewId, email: input.email, columns: input.columns }
      )
    ),

  listViewCopies: protectedProcedure
    .input(z.object({ viewId: Uuid }))
    .query(({ input, ctx }) =>
      listViewCopies(shareActorFromCtx(ctx), input.viewId)
    ),

  listPageShares: protectedProcedure
    .input(z.object({ documentId: Uuid }))
    .query(({ input, ctx }) =>
      listPageShares(shareActorFromCtx(ctx), input.documentId)
    ),

  /** What sending or publishing a web page would send, said before it is. */
  pageSending: protectedProcedure
    .input(z.object({ documentId: Uuid }))
    .query(({ input, ctx }) =>
      pageSending(shareActorFromCtx(ctx), input.documentId)
    ),

  listLooseViewCopies: protectedProcedure.query(({ ctx }) =>
    listLooseViewCopies(shareActorFromCtx(ctx))
  ),

  // The config is validated (strictly) by the service, which owns its schema.
  configureSite: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "projects", field: "projectId" },
      })
    )
    .input(
      z.object({
        projectId: Uuid,
        homeWorkspaceId: Uuid.optional(),
        config: z.unknown(),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      configureSite(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        {
          projectId: input.projectId,
          homeWorkspaceId: input.homeWorkspaceId ?? null,
          config: input.config,
        }
      )
    ),

  publishSite: credentialProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(z.object({ siteId: Uuid }))
    .mutation(({ input, ctx }) =>
      publishSite(shareActorFromCtx(ctx), input.siteId)
    ),

  rotateSiteToken: credentialProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(z.object({ siteId: Uuid }))
    .mutation(({ input, ctx }) =>
      rotateSiteToken(shareActorFromCtx(ctx), input.siteId)
    ),

  unpublishSite: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(z.object({ siteId: Uuid }))
    .mutation(({ input, ctx }) =>
      unpublishSite(shareActorFromCtx(ctx), input.siteId)
    ),

  publishToSite: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(
      z.object({
        siteId: Uuid,
        entityIds: SiteRecordIds,
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      publishToSite(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        input
      )
    ),

  unpublishFromSite: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(z.object({ siteId: Uuid, entityIds: SiteRecordIds.optional() }))
    .mutation(({ input, ctx }) =>
      unpublishFromSite(shareActorFromCtx(ctx), input)
    ),

  publishChartsToSite: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(
      z.object({
        siteId: Uuid,
        charts: z
          .array(
            z.object({
              cellInstanceId: Uuid,
              mode: z.enum(CHART_MODES),
              slug: z.string().max(96).nullable().optional(),
            })
          )
          .min(1)
          .max(SITE_PUBLISH_MAX_CHARTS),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      publishChartsToSite(
        { ...shareActorFromCtx(ctx), reasoning: input.reasoning },
        input
      )
    ),

  unpublishChartsFromSite: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(
      z.object({
        siteId: Uuid,
        cellInstanceIds: z.array(Uuid).min(1).max(SITE_PUBLISH_MAX_CHARTS),
      })
    )
    .mutation(({ input, ctx }) =>
      unpublishChartsFromSite(shareActorFromCtx(ctx), input)
    ),

  revokeSite: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "resource_shares", field: "siteId" },
      })
    )
    .input(z.object({ siteId: Uuid }))
    .mutation(({ input, ctx }) =>
      revokeSite(shareActorFromCtx(ctx), input.siteId)
    ),

  siteStatus: protectedProcedure
    .input(
      z
        .union([z.object({ siteId: Uuid }), z.object({ projectId: Uuid })])
        .and(SiteMembersPage)
    )
    .query(({ input, ctx }) => siteStatus(shareActorFromCtx(ctx), input)),

  getPolicy: protectedProcedure
    .input(z.object({ workspaceId: Uuid }))
    .query(({ input, ctx }) =>
      getExposurePolicy(shareActorFromCtx(ctx), input.workspaceId)
    ),

  setPolicy: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "space.manage",
        target: { on: "space", field: "workspaceId" },
      })
    )
    .input(
      z.object({
        workspaceId: Uuid,
        // The strict, COMPLETE policy schema (no `update` / `delete`; every
        // kind × audience × action + public `fields` required — a partial
        // payload is refused, never erased). The service re-validates it.
        // `null` resets to the code default.
        policy: ExposurePolicyInputSchema.nullable(),
      })
    )
    .mutation(({ input, ctx }) =>
      setExposurePolicy(shareActorFromCtx(ctx), input.workspaceId, input.policy)
    ),

  // Kept OFF `setPolicy`'s response on purpose: that response is the policy
  // itself, and clients store it as the `getPolicy` answer they send back.
  policyChangeEffect: protectedProcedure.query(() => POLICY_CHANGE_EFFECT),

  getPublicDoors: protectedProcedure
    .input(z.object({ workspaceId: Uuid }))
    .query(({ input, ctx }) =>
      getPublicDoors(shareActorFromCtx(ctx), input.workspaceId)
    ),

  setPublicDoors: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "space.manage",
        target: { on: "space", field: "workspaceId" },
      })
    )
    .input(
      z.object({
        workspaceId: Uuid,
        // true = on, false = off, null = back to the pod default.
        enabled: z.boolean().nullable(),
      })
    )
    .mutation(({ input, ctx }) =>
      setPublicDoors(shareActorFromCtx(ctx), input.workspaceId, input.enabled)
    ),
});
