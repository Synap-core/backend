/**
 * reconcileWorkspacesToTemplates
 * ==============================
 *
 * Boot-time convergence: for every workspace whose stamped template identity
 * (`settings.packageSlug` → the promoted `package_slug` column →
 * `settings.workspaceSubtype`, in that order — see `templateKeyOf` below for
 * why the SLUG and not the subtype is the key) resolves to a canonical template
 * in `@synap-core/workspace-templates` (crm, content-studio, brand-library, …),
 * additively reconcile the live workspace to that template — creating any
 * missing profiles, workspace-overlay properties, and entity-link relation defs.
 *
 * A workspace with NO stamped identity is invisible to this pass by design —
 * the field that identifies it is the field that is missing. Recovering those
 * orphans is `backfill-workspace-identity.ts`'s job, behind an explicit opt-in;
 * this pass never infers.
 *
 * WHY THIS EXISTS: workspace schema updates used to depend on a specific frontend
 * app loading in a browser (the CRM app's client-side `reconcileCrmSchema`). That
 * meant a template change (e.g. adding the `partner` profile) never reached a
 * workspace unless someone opened that one app. This hook makes the update
 * SERVER-SIDE and deterministic: every pod boot (i.e. every deploy) syncs all
 * workspaces to their canonical templates, no frontend required.
 *
 * The canonical definition comes from the CACHE-FIRST resolver
 * (`resolveWorkspaceTemplate`): a template edited/published on the Control Plane
 * lands in `cp_catalog_cache` (synced every 10 min) and converges here on the
 * NEXT boot — no Docker redeploy required. On any cache miss / CP-down the
 * resolver falls back to the frozen `@synap-core/workspace-templates` bundle the
 * pod was built with. This pass applies that bundle only where the catalog never
 * served the pod or the space (`leaveAsIsAtStart`): it may be months older than
 * what the space has, and a start never goes back. This is the SAME door
 * the one template apply (`applyTemplate`) uses for an install or update.
 *
 * Idempotent + additive + non-fatal:
 *  - `reconcileWorkspaceFromDefinition` only CREATES what's missing; it never
 *    mutates or deletes live profiles/properties (type mismatches are reported as
 *    conflicts and left untouched).
 *  - A failure on one workspace is logged and skipped — it never blocks boot.
 *
 * ORDER MATTERS — DEPS FIRST. A `scope: shared` profile is ONE pod-wide row, and
 * whichever template reaches it first seeds its base body (later templates only
 * add workspace overlays). This pass used to iterate an unordered SELECT, so a
 * pod holding `marketing-campaign` + `ecosystem` with no pod-wide `lead` row yet
 * could reconcile marketing first and seed the shared `lead` base from marketing's
 * body instead of foundation's SSOT body — every later workspace then granting
 * onto the wrong base. The install path never had this hole
 * (`resolvePackageDependencies` walks deps-first); this one did. Rows are now
 * sorted by `orderWorkspacesByTemplateDependencies`, which reads each RESOLVED
 * template's OWN declared `dependencies` (from the same cache-first resolver) —
 * no domain slug is hardcoded here.
 */

import { createLogger } from "@synap-core/core";
import {
  getDb,
  workspaces,
  reconcileWorkspaceFromDefinition,
  readTemplateState,
  layerOneUnconvergedLines,
  templateNamesOffered,
  templateWaits,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import {
  orderWorkspacesByTemplateDependencies,
  resolveWorkspaceTemplate,
  reconcileWorkspacePlaybooksToTemplate,
  playbookReportConverged,
  reconcileInstalledPacks,
  resolveTemplateCatalog,
  readOverlayLedger,
  applyTemplateRules,
  templateRulesConverged,
  baseDefaultsVersion,
  isSuperseded,
  dateOldNos,
  noteBaseDefaultsAtStart,
  leaveAsIsAtStart,
  installedForStart,
  templateGuessOf,
  finishBootConvergence,
  overlayDefinitionForIdentifiedBase,
  type ResolvedWorkspaceTemplate,
  type TemplateCatalogView,
} from "@synap/api";

const logger = createLogger({ module: "reconcile-workspaces-to-templates" });

export async function reconcileWorkspacesToTemplates(): Promise<void> {
  const db = await getDb();

  const allRows = await db
    .select({
      id: workspaces.id,
      ownerId: workspaces.ownerId,
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
      provisioningProposalId: workspaces.provisioningProposalId,
      archivedAt: workspaces.archivedAt,
    })
    .from(workspaces);

  // ARCHIVED workspaces are frozen: none of the passes below touch them. Before
  // this, an archived workspace was re-grown every boot — the base pass
  // re-created a deleted "Generate report" automation as ACTIVE, and the domain
  // pass re-added template profiles/views/sidebar items to a workspace the user
  // had retired (R7, 2026-09-27: Agent Fleet / Synap Dev). Nothing is lost: the
  // pass is additive and runs every boot, so an UNARCHIVED workspace converges
  // on the next boot exactly as if it had never been skipped.
  const rows = allRows.filter((ws) => ws.archivedAt == null);
  const archivedSkipped = allRows.length - rows.length;

  let reconciled = 0;
  let skipped = 0;
  let failed = 0;

  // ── Synap's defaults (the `base` template) ──────────────────────────────────
  // A start applies none of them (founder, 23 Dec 2026): it records where each
  // space stands, and a space they would change waits for its person on Updates.
  // Every space, templated or not.
  const baseTemplate = await resolveWorkspaceTemplate("base");
  if (baseTemplate) {
    const stands = { current: 0, waiting: 0, failed: 0 };
    const older = isSuperseded(baseDefaultsVersion(baseTemplate), rows);
    for (const ws of rows) {
      stands[
        await noteBaseDefaultsAtStart({
          workspaceId: ws.id,
          userId: ws.ownerId,
          base: baseTemplate,
          older,
        })
      ]++;
    }
    logger.info(
      { ...stands, total: rows.length },
      "Synap's defaults: where each space stands"
    );
  } else {
    logger.warn(
      "Base template unresolved: where each space stands with Synap's defaults was not recorded this start"
    );
  }

  // Resolve each DISTINCT template key ONCE through the cache-first resolver (CP
  // catalog cache → frozen bundle). Async, so it can't run inside the pure
  // synchronous `orderWorkspacesByTemplateDependencies` lookup — pre-resolve
  // here, then feed the ordering a sync lookup backed by this map. A `null`
  // resolution (neither cache nor bundle knows the slug) matches the old
  // `!getWorkspaceTemplate(key)` skip exactly.
  //
  // ⚠️ THE KEY IS THE TEMPLATE SLUG, NOT THE SUBTYPE. This resolved by
  // `settings.workspaceSubtype` alone, which is wrong in BOTH directions
  // because `subtype` is not a template identity:
  //   • it is not injective — `crm` is the declared subtype of THREE bundled
  //     templates (crm, business-developer, networking), `research-base` of
  //     three, `brand-library`/`ecosystem`/`operations` of two each. A
  //     `business-developer` workspace stamped subtype "crm" resolved the
  //     `crm` template and converged to the WRONG schema;
  //   • it often is not a lookup key at all — 10 of 30 bundled templates have
  //     `workspace.subtype !== meta.slug` (`builder-workspace` declares
  //     subtype "builder"), and both `WORKSPACE_TEMPLATES` and
  //     `cp_catalog_cache` are keyed by SLUG, so `resolveWorkspaceTemplate`
  //     returned null and the workspace was skipped FOREVER.
  // `packageSlug` (JSONB, dual-written to the promoted `package_slug` column
  // by `mergeSettings`) IS that key on both resolution paths. Subtype stays as
  // the last fallback so a legacy row whose subtype happens to also be a
  // template slug keeps converging exactly as before — this only ever ADDS
  // resolvable rows, never redirects one that already resolved by slug.
  //
  // This stays STRICTLY a read of a stamp the workspace already earned. No
  // inference happens here by design: fingerprint-based identification lives
  // in `backfill-workspace-identity.ts`, behind an explicit opt-in, because a
  // silent mis-identification inside the boot reconciler would additively pour
  // the wrong template's profiles and views into a live workspace.
  const templateKeyOf = (ws: (typeof rows)[number]): string | undefined => {
    const settings = ws.settings as { workspaceSubtype?: string } | null;
    return (
      readTemplateState(ws.settings, { packageSlug: ws.packageSlug })?.slug ??
      settings?.workspaceSubtype ??
      undefined
    );
  };

  const resolvedByKey = new Map<string, ResolvedWorkspaceTemplate | null>();
  for (const ws of rows) {
    const key = templateKeyOf(ws);
    if (!key || resolvedByKey.has(key)) continue;
    resolvedByKey.set(
      key,
      await resolveWorkspaceTemplate(key, { atStart: true })
    );
  }

  // Sync lookup for the deps-first ordering, backed by the pre-resolved map.
  // Node identity lives in template-slug space (== the subtype); dependency
  // edges come from the RESOLVED template's own `dependencies` (freshest CP
  // graph on a cache hit, frozen-bundle graph offline).
  const lookupTemplate = (key: string) => {
    const resolved = resolvedByKey.get(key);
    if (!resolved) return undefined;
    return {
      meta: { slug: key },
      dependencies: resolved.dependencies.map((d) => ({ slug: d.slug })),
    };
  };

  // Order deps-first so a workspace whose template another depends on seeds
  // shared pod-wide bases before its consumers reconcile. Rows with no subtype /
  // no template / caught in a dependency cycle are all preserved — the sort
  // never drops a row, so this stays a full pass over every workspace.
  const ordered = orderWorkspacesByTemplateDependencies(
    rows.map((ws) => ({ ws, subtype: templateKeyOf(ws) })),
    lookupTemplate
  );

  let versionHeld = 0;
  let leftAsIs = 0;
  /** Records written this start, on spaces and extensions older than them. */
  let recorded = 0;

  // What this start creates is new to every space: any of them that declares it
  // gets it. What existed before is never shared further by a start.
  const createdInPass = new Set<string>();
  for (const { ws, subtype: templateKey } of ordered) {
    // No subtype (e.g. a bare "personal" workspace) or no template resolves for
    // it (cache miss AND not in the frozen bundle) → nothing to converge to.
    const resolved = templateKey ? resolvedByKey.get(templateKey) : undefined;
    if (!templateKey || !resolved) {
      skipped++;
      continue;
    }
    // Known only by its old subtype: nothing here saves that as its template.
    // A person accepting the update does (`templateGuessOf`).
    const guess = templateGuessOf(ws);
    if (guess?.several) {
      skipped++;
      logger.warn(
        { workspaceId: ws.id, subtype: guess.slug },
        "Space left as it is: several templates make a space of its subtype, so none can be named as its own"
      );
      continue;
    }
    const given = readTemplateState(ws.settings, {
      packageSlug: ws.packageSlug,
    });
    if (
      leaveAsIsAtStart({
        workspaceId: ws.id,
        slug: templateKey,
        resolved,
        recordedVersion: given?.version,
        state: given,
      })
    ) {
      leftAsIs++;
      logger.warn(
        { workspaceId: ws.id, templateKey },
        "Space left as it is: what the catalog gave of its template may be older than what it has"
      );
      continue;
    }

    try {
      // PLAYBOOKS FIRST — the stamp must be EARNED (backend-rules invariant 1).
      // `packageVersion` is the CP's whole-template hash, so the pod cannot
      // narrow it; this pass used to stamp it after a layer-1 reconcile that
      // explicitly did NOT look at playbooks, so template_health reported
      // "in sync" while a template's playbook stages / scope never arrived.
      // The comparator covers what the stamp claims: the template's playbooks
      // are COMPARED here (what it changed waits for a person's yes, a person's
      // own playbook is left alone), and the version is stamped only when
      // nothing waits. This pass is not stamp-gated: it runs every boot.
      const playbookReport = await reconcileWorkspacePlaybooksToTemplate({
        workspaceId: ws.id,
        userId: ws.ownerId,
        templatePlaybooks:
          (resolved.packageDefinition.playbooks as unknown[] | undefined) ?? [],
        packageSlug: templateKey,
        packageVersion: resolved.version ?? null,
        installedAt: new Date().toISOString(),
      });
      // A PROPOSED change is queued, not applied — it withholds the stamp too.
      const playbooksConverged = playbookReportConverged(playbookReport);
      if (!playbooksConverged) {
        logger.warn(
          {
            workspaceId: ws.id,
            templateKey,
            failed: playbookReport.failed,
            proposed: playbookReport.results
              .filter((r) => r.kind === "proposed")
              .map((r) => r.name),
            held: playbookReport.results
              .filter((r) => r.kind === "held")
              .map((r) => r.name),
          },
          "Template playbooks did not converge (failed, only proposed, or held for an accepted update) — packageVersion stamp withheld"
        );
      }

      // TEMPLATE RULES — the install path's door, read only at a start: a rule
      // the template added or changed is `held` for the update a person
      // accepts. Rules are part of the whole-template hash, so one that waits
      // withholds the version stamp exactly like a playbook does.
      // Its own try: a failed rules read must not cost the space its
      // profile/brief reconcile below — it only withholds the stamp.
      let ruleOutcomes: Awaited<ReturnType<typeof applyTemplateRules>>;
      try {
        ruleOutcomes = await applyTemplateRules({
          workspaceId: ws.id,
          userId: ws.ownerId,
          templateSlug: templateKey,
          rules: (resolved.packageDefinition as { rules?: unknown }).rules,
          atStart: true,
        });
      } catch (err) {
        ruleOutcomes = [
          {
            key: "(template rules)",
            status: "failed",
            reason: err instanceof Error ? err.message : String(err),
          },
        ];
      }
      const rulesConverged = templateRulesConverged(ruleOutcomes);
      const ruleChanges = ruleOutcomes.filter(
        (o) => o.status !== "unchanged" && o.status !== "kept"
      );
      if (ruleChanges.length > 0) {
        logger[rulesConverged ? "info" : "warn"](
          { workspaceId: ws.id, templateKey, rules: ruleChanges },
          rulesConverged
            ? "Template rules reconciled"
            : "Template rules did not converge — packageVersion stamp withheld"
        );
      }

      // Layer 1, additively, binding the template identity (never the
      // version: this util does not stamp).
      // An OVERLAY attached to a space that had no identity IS its identity,
      // but its shell (subtype, visibility) is its BASE's: written here, it
      // relabelled the space at every boot, and a lookup by subtype could then
      // pick it as the base. Same shell-less definition as the pack pass.
      const definition =
        resolved.workspaceDefinition as unknown as WorkspaceDefinitionInput;
      const isOverlay = resolved.dependencies.some(
        (d) => (d.relation ?? "require") === "compose"
      );
      const layer = (d: WorkspaceDefinitionInput) =>
        isOverlay ? overlayDefinitionForIdentifiedBase(d) : d;
      // A space older than the record of what its template gave: written now,
      // from the version it has, when that version is proven.
      const installed = guess
        ? {}
        : await installedForStart({
            workspaceId: ws.id,
            slug: templateKey,
            resolved,
            layer,
          });
      const report = await reconcileWorkspaceFromDefinition({
        workspaceId: ws.id,
        userId: ws.ownerId,
        definition: layer(definition),
        ...installed,
        ...(guess
          ? { installedByPackage: templateKey }
          : { packageSlug: templateKey }),
        createdInPass,
      });
      if (report.recorded) {
        recorded++;
        logger.info(
          { workspaceId: ws.id, templateKey, ...report.recorded },
          "What this space was given is on record now: what the person changed and removed stays theirs"
        );
      }
      // A template lifecycle layer 1 could not declare (the `campaign` kind
      // two spaces reuse, 2026-12-07: no lifecycle on the pod while health
      // read "current") did not converge: it withholds the stamp exactly like
      // playbooks and rules do, and the next boot tries again.
      // So does a kind it declares that this space does not use.
      const layerOneLines = layerOneUnconvergedLines(report);
      const layerOneConverged = layerOneLines.length === 0;
      if (!layerOneConverged) {
        logger.warn(
          { workspaceId: ws.id, templateKey, notConverged: layerOneLines },
          "Template layer 1 did not converge — packageVersion stamp withheld"
        );
      }

      // THE STAMP, through the one finisher's boot channel — only for what
      // this pass CHECKED: layer 1 (its lifecycles included) + playbooks +
      // rules converged. The channel
      // holds it while a consentable data change is pending or unmeasurable
      // (TEMPLATE-LIFECYCLE Contract C, the same hold as every other stamp —
      // recorded on the space; the person consents at `synap templates
      // update`), while the space's last apply is unfinished, and whenever
      // the template declares a layer-2 kind this pass does not converge
      // (capabilities, skills, cells…): the version is the WHOLE-template
      // hash, and boot never runs the rest of layer 2 unattended.
      const current = readTemplateState(ws.settings, {
        packageSlug: ws.packageSlug,
      });
      if (
        !guess &&
        playbooksConverged &&
        rulesConverged &&
        layerOneConverged &&
        // What waits for an update a person accepts: stamping the version
        // would hide that update.
        templateNamesOffered(report).length === 0 &&
        templateWaits(report, current?.declinedItems).length === 0 &&
        resolved.version &&
        resolved.version !== current?.version
      ) {
        const boot = await finishBootConvergence({
          workspaceId: ws.id,
          userId: ws.ownerId,
          template: {
            version: resolved.version,
            templatePackage: resolved.packageDefinition,
            converged: ["playbooks", "rules"],
          },
        });
        if (boot.held) {
          versionHeld++;
          logger.warn(
            {
              workspaceId: ws.id,
              templateKey,
              version: resolved.version,
              held: boot.held,
            },
            "Template version stamp held: data changes await consent (synap templates update)"
          );
        }
        if (boot.uncovered.length > 0) {
          versionHeld++;
          logger.info(
            {
              workspaceId: ws.id,
              templateKey,
              version: resolved.version,
              uncovered: boot.uncovered,
            },
            "Template version stamp held: the template declares layer-2 kinds boot does not apply (synap templates update)"
          );
        }
      }

      const changed =
        report.profiles.added.length +
        report.properties.added.length +
        report.entityLinks.added.length +
        report.home.blocksAdded.length +
        report.layout.sidebarItemsAdded.length +
        Number(report.layout.primarySurfaceChanged);

      if (changed > 0) {
        logger.info(
          {
            workspaceId: ws.id,
            templateKey,
            source: resolved.source,
            version: resolved.version,
            profilesAdded: report.profiles.added,
            propertiesAdded: report.properties.added.length,
            entityLinksAdded: report.entityLinks.added.length,
            primarySurfaceChanged: report.layout.primarySurfaceChanged,
            propertyConflicts: report.properties.conflicts,
          },
          "Workspace reconciled to canonical template"
        );
      }
      reconciled++;
    } catch (err) {
      failed++;
      logger.warn(
        { err, workspaceId: ws.id, templateKey },
        "Workspace template reconcile failed (non-fatal)"
      );
    }
  }

  // ── Overlay packs (`settings.installedPacks`) ─────────────────────────────
  // A pack layered onto a workspace (business-model on Foundation, grants on
  // Operations, a D8 pack on its primary domain) is NOT the workspace's
  // identity, so the pass above never saw it. Re-sync each recorded pack
  // additively (never its identity) + its playbooks; its ledger version
  // advances only when that converged.
  const packMemo = new Map<string, Promise<ResolvedWorkspaceTemplate | null>>();
  const resolvePack = (slug: string) => {
    if (!packMemo.has(slug))
      packMemo.set(slug, resolveWorkspaceTemplate(slug, { atStart: true }));
    return packMemo.get(slug)!;
  };
  // The catalog standing, read ONCE, says WHY an overlay did not resolve
  // (retired / not in the catalog / catalog unknown). A failed read is passed
  // as `null` — "catalog unknown" — never folded into "not there".
  let overlayCatalog: TemplateCatalogView | null = null;
  try {
    overlayCatalog = await resolveTemplateCatalog(
      rows.flatMap((ws) => readOverlayLedger(ws.settings).map((o) => o.slug))
    );
  } catch (err) {
    logger.warn(
      { err },
      "Template catalog unreadable: overlay skips will say 'catalog unknown'"
    );
  }
  for (const ws of rows) {
    try {
      const outcomes = await reconcileInstalledPacks({
        workspaceId: ws.id,
        ownerId: ws.ownerId,
        settings: ws.settings as Record<string, unknown> | null,
        resolve: resolvePack,
        createdInPass,
        catalog: overlayCatalog,
      });
      recorded += outcomes.filter((o) => o.recorded).length;
      const notable = outcomes.filter(
        (o) => o.status !== "skipped" && o.status !== "off"
      );
      if (notable.length > 0) {
        logger.info(
          { workspaceId: ws.id, packs: notable },
          "Installed packs reconciled"
        );
      }
      const offUnreadable = outcomes.filter(
        (o) => o.status === "off" && o.reason
      );
      if (offUnreadable.length > 0) {
        logger.warn(
          { workspaceId: ws.id, packs: offUnreadable },
          "Switched-off extensions whose off record cannot be read: left off"
        );
      }
      const skipped = outcomes.filter((o) => o.status === "skipped");
      if (skipped.length > 0) {
        logger.warn(
          {
            workspaceId: ws.id,
            packs: skipped.map((o) => ({
              slug: o.slug,
              lifecycle: o.lifecycle,
              replacedBy: o.replacedBy,
              reason: o.reason,
            })),
          },
          "Installed packs skipped: their template did not resolve"
        );
      }
    } catch (err) {
      logger.warn(
        { err, workspaceId: ws.id },
        "Installed-pack reconcile failed (non-fatal)"
      );
    }
    try {
      await dateOldNos(ws);
    } catch (err) {
      // Its old answers still hold; the next start dates them.
      logger.warn(
        { err, workspaceId: ws.id },
        "What a space said no to was not dated (non-fatal)"
      );
    }
  }

  logger.info(
    {
      reconciled,
      skipped,
      leftAsIs,
      failed,
      archivedSkipped,
      versionHeld,
      recorded,
      total: rows.length,
    },
    "Workspace→template reconcile pass complete"
  );
}
