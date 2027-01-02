/**
 * Import Router
 *
 * Bulk import of user data: JSON → channels/messages, Markdown → entities (+ optional docs),
 * CSV → entities (with optional profile creation). Other files stored only.
 * Reuses documents.upload, entities.create, chat.createExternalChannel + message insert.
 */

import { requireOwnedSessionHandle } from "./hub-protocol/_middleware/session.js";
import { z } from "zod";
import { IMPORT_ENGINES } from "../import/import-engines.js";
import { router, workspaceProcedure, podProcedure } from "../trpc.js";
import { getDb } from "@synap/database";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { createLogger } from "@synap-core/core";
import { ImportOrchestrator } from "../services/import-orchestrator.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { importCurateProcedures } from "./import-curate.js";
import { SOURCE_ROOT_ID_PATTERN } from "../import/import-stable-identity.js";

const logger = createLogger({ module: "import-router" });

// ─── Schemas ─────────────────────────────────────────────────────────────────
// Preview-before-apply (the in-app import "reveal"). Raw text items (not base64)
// — markdown/obsidian/csv/bookmark — structured into a composite graph the user
// reviews inline, then materializes by echoing back the SAME operations.
const RevealSource = z.enum(["obsidian", "markdown", "csv", "bookmark"]);

/**
 * The space ONE item goes to (the CLI's `--home-map`): wins over the AI's pick
 * and a path match; refused when it is not one of the key's reachable spaces
 * (`services/import/item-homes.ts`). Omitted: the item follows the run.
 */
const ImportItemWorkspaceId = z.string().uuid().optional();

const AnalyzeImportSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  source: RevealSource,
  items: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        content: z.string().max(200_000),
        workspaceId: ImportItemWorkspaceId,
      })
    )
    .min(1)
    .max(2000),
  relationType: z.string().min(1).max(64).optional(),
  // Import is deterministic by default (D4): the content is read with a model
  // only when the caller opts in. Build reads kept items itself, by note.
  aiStructure: z.boolean().optional().default(false),
  // How a deep import draws records out of prose (plan 4ad38d8f): `draw`
  // (default) or `units` (segment first, the AI labels each unit).
  engine: z.enum(IMPORT_ENGINES).optional(),
  // Pre-existing focus session to attach this import's proposals to. Omitted →
  // analyze may mint an Import session (N≥2 or forceSession) and returns its id.
  sessionId: z.string().uuid().optional(),
  projectId: z.string().uuid().nullish(),
  /** Force mint Import session even when N&lt;2. */
  forceSession: z.boolean().optional(),
  // Playbook to template the import session from. When present, analyze()
  // instantiates a playbook-templated session (goal, expectedOutputs, playbookId
  // FK, instantiated_from link) instead of a bare Import session.
  playbookId: z.string().uuid().optional(),
  playbookParams: z.record(z.string(), z.string()).optional(),
  /**
   * Structure only — no durable import.graph proposal (CLI --dry-run).
   * Prevents inbox spam from preview/analyze loops.
   */
  previewOnly: z.boolean().optional(),
  /**
   * The source root, the same on every run of it (the CLI's id for a folder or
   * vault). A re-run then skips unchanged files, updates changed ones and
   * reports the missing ones. Send it only with the whole root.
   */
  sourceRootId: z.string().regex(SOURCE_ROOT_ID_PATTERN).optional(),
});

const applyImportOpsOrProposal = (
  v: { operations?: unknown[]; proposalId?: string },
  ctx: z.RefinementCtx
) => {
  const hasOps = Array.isArray(v.operations) && v.operations.length > 0;
  if (!hasOps && !v.proposalId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "Either operations (min 1) or proposalId is required (proposal is SSOT for ops when set)",
      path: ["operations"],
    });
  }
};

const ApplyImportBaseSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  source: RevealSource,
  // Ops echoed from analyze. Optional when proposalId is set — the stored
  // proposal is SSOT for ops (HITL: preview = commit). Required when no proposalId.
  operations: z.array(z.record(z.string(), z.unknown())).max(8000).optional(),
  // Client-stable idempotency namespace (U1). Prefer the analyze proposalId.
  // When omitted, server derives a stable key (proposalId field or op-ref hash).
  idempotencyKey: z.string().max(200).optional(),
  // Analyze proposal id — SSOT for ops when present; default idempotencyKey.
  proposalId: z.string().uuid().optional(),
  // Session this apply's writes belong to (the id returned by analyze). Threaded
  // onto the orchestrator so the import groups under its session. Optional.
  sessionId: z.string().uuid().optional(),
  projectId: z.string().uuid().nullish(),
});

const ApplyImportSchema = ApplyImportBaseSchema.superRefine(
  applyImportOpsOrProposal
);

// The large corpus — same shape as analyze with raised ceilings. The Hub REST
// door `POST /import/enqueue-corpus` hands it to the `import-corpus` pg-boss
// worker, whose orchestrator splits it into chunks while preserving
// cross-chunk dedup. The ceilings stay bounded (not "no cap") by an aggregate
// byte budget. (The tRPC `analyzeLarge` / `enqueueLargeImport` / `applyLarge`
// doors had no client and were removed, intake waves 3+6.)
const MAX_LARGE_CONTENT_BYTES = 48 * 1024 * 1024; // 48MB total text/request

/**
 * Exported for the Hub REST door (`POST /import/enqueue-corpus`), which
 * validates it: the item caps and the aggregate byte budget are declared once.
 */
export const AnalyzeLargeImportSchema = AnalyzeImportSchema.extend({
  items: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        content: z.string().max(200_000),
        workspaceId: ImportItemWorkspaceId,
      })
    )
    .min(1)
    .max(4_000)
    .superRefine((items, ctx) => {
      const bytes = items.reduce((sum, it) => sum + it.content.length, 0);
      if (bytes > MAX_LARGE_CONTENT_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Import too large (${Math.round(bytes / 1024 / 1024)}MB). Split it into smaller batches (max ${MAX_LARGE_CONTENT_BYTES / 1024 / 1024}MB).`,
        });
      }
    }),
});

// ─── Router ─────────────────────────────────────────────────────────────────

export const importRouter = router({
  // Import → Curate → Build (metadata-first import): stage, list, get, group,
  // curate, attachFile, build, discard — see ./import-curate.ts.
  ...importCurateProcedures,

  /**
   * Preview the structured import graph WITHOUT writing entities. Returns the
   * composite operations (so the client renders the CompositeProposalGraph
   * reveal inline) plus a governed `import.graph` proposal id. Pair with `apply`.
   */
  analyze: podProcedure
    .input(AnalyzeImportSchema)
    .mutation(async ({ ctx, input }) => {
      const workspaceId = input.workspaceId ?? ctx.workspaceId ?? null;
      const orchestrator = new ImportOrchestrator({
        workspaceId,
        userId: ctx.userId as string,
        trpcCtx: ctx as unknown as Record<string, unknown>,
        sessionId: input.sessionId ?? null,
        projectId: input.projectId ?? null,
        playbookId: input.playbookId ?? null,
      });
      return orchestrator.analyze({
        source: input.source,
        items: input.items,
        relationType: input.relationType,
        aiStructure: input.aiStructure,
        ...(input.engine ? { engine: input.engine } : {}),
        sessionId: input.sessionId ?? null,
        projectId: input.projectId ?? null,
        forceSession: input.forceSession,
        playbookId: input.playbookId ?? null,
        playbookParams: input.playbookParams,
        previewOnly: input.previewOnly,
        ...(input.sourceRootId ? { sourceRootId: input.sourceRootId } : {}),
      });
    }),

  /**
   * Materialize the previewed graph. When `proposalId` is set the stored
   * proposal ops are SSOT (HITL); otherwise client-echoed `operations` from
   * analyze are required. User-confirmed direct write (preview was the review).
   */
  // NOTE: must NOT be named `apply` — tRPC v11.17+ rejects reserved words
  // (Function.prototype.apply) as procedure keys and refuses to build the router.
  applyImport: podProcedure
    .input(ApplyImportSchema)
    .mutation(async ({ ctx, input }) => {
      const workspaceId = input.workspaceId ?? ctx.workspaceId ?? null;
      // The session the import is recorded under must be the caller's own: a
      // body handle that is not, or names no session, is refused before
      // anything is written (the same door as the Hub import doors).
      const sessionId =
        (await requireOwnedSessionHandle(
          ctx.userId as string,
          null,
          input.sessionId
        )) ?? null;
      const orchestrator = new ImportOrchestrator({
        workspaceId,
        userId: ctx.userId as string,
        trpcCtx: ctx as unknown as Record<string, unknown>,
        sessionId,
        projectId: input.projectId ?? null,
      });
      return orchestrator.apply({
        source: input.source,
        operations: input.operations as
          CompositeProposalOperation[] | undefined,
        idempotencyKey: input.idempotencyKey,
        proposalId: input.proposalId,
      });
    }),

  // ─── LinkedIn connections bulk import ───────────────────────────────────────

  /**
   * Queue a batch of LinkedIn connections for server-side entity creation.
   *
   * The client parses the LinkedIn Connections.csv and sends the contact list
   * here. Heavy entity creation + dedup runs asynchronously via pg-boss so
   * the HTTP request returns immediately.
   */
  linkedInContacts: workspaceProcedure
    .input(
      z.object({
        contacts: z
          .array(
            z.object({
              externalId: z.string().min(1),
              name: z.string().min(1).max(500),
              email: z.string().nullable().optional(),
              company: z.string().nullable().optional(),
              role: z.string().nullable().optional(),
              connectedOn: z.string().nullable().optional(),
            })
          )
          .min(1)
          .max(5000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Importing contacts needs write access in the space: the queued job
      // creates records directly, so check before anything is queued.
      await assertWorkspaceWrite(await getDb(), ctx.userId, {
        workspaceId: ctx.workspaceId,
      });
      const orchestrator = new ImportOrchestrator({
        workspaceId: ctx.workspaceId!,
        userId: ctx.userId!,
        trpcCtx: ctx as unknown as Record<string, unknown>,
      });
      const result = await orchestrator.queueLinkedInContacts(input.contacts);
      logger.info(
        {
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          queuedCount: input.contacts.length,
          ...result,
        },
        "LinkedIn bulk import job queued via orchestrator"
      );
      return result;
    }),

  previewModeling: workspaceProcedure
    .input(
      z.object({
        source: z.enum([
          "csv",
          "json",
          "markdown",
          "bookmarks_html",
          "contacts_device",
          "telegram_archive",
          "linkedin_archive",
          "connector_sync",
          "local_migration",
        ]),
        sampleRows: z.array(z.record(z.string(), z.unknown())).max(200),
      })
    )
    .query(async ({ ctx, input }) => {
      const orchestrator = new ImportOrchestrator({
        workspaceId: ctx.workspaceId!,
        userId: ctx.userId!,
        trpcCtx: ctx as unknown as Record<string, unknown>,
      });
      return orchestrator.previewModeling(input.sampleRows, input.source);
    }),
});
