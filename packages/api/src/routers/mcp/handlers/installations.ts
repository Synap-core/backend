/**
 * MCP tool handler — what is installed on the person's computers (installer
 * reconciliation f75fbb48 §3.6, A's U9 name): which computer has which
 * capability, its lifecycle and its derived health. The same service and
 * owner floor as Hub REST `GET /installations`
 * (`services/installations/installations.ts`). Read-only: asking for an
 * install is `POST /installations/request`.
 */
import { TRPCError } from "@trpc/server";
import { AccessContext } from "../../../access/index.js";
import {
  getInstallationDetail,
  listInstallations,
  loadInstallableCapability,
} from "../../../services/installations/installations.js";
import {
  computerChoices,
  findPersonsComputer,
  listPersonsComputers,
  loadCatalogCapability,
  requestInstallation,
  requestPodInstall,
} from "../../../services/installations/request-installation.js";
import {
  ok,
  readReasoning,
  requireScope,
  type McpHandlerMap,
} from "./shared.js";
import { fullUuidError } from "../tool-errors.js";
import { computerFromDeviceArgs } from "../../../services/fleet/devices.js";

/** Where a refused capability CAN go: its computer blocks, read once. */
async function manifestFor(
  capabilityKey: string
): Promise<Record<string, unknown> | null> {
  const onPod = await loadInstallableCapability(capabilityKey);
  if (onPod) return onPod.manifest;
  const catalog = await loadCatalogCapability(capabilityKey).catch(() => null);
  return catalog?.installable?.manifest ?? null;
}

const SLUG = /^[a-z0-9][a-z0-9.-]{0,63}$/;

export const installationHandlers = {
  synap_list_installations: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.read", ctx.toolName);
    const access = AccessContext.agent({
      userId: ctx.userId,
      agentUserId: ctx.agentUserId,
    });
    // DETAIL: one installation with its approved snapshot and its drift
    // against the pod's current definition (ticket c5e95df3).
    if (ctx.args.installationId !== undefined) {
      const id = ctx.args.installationId.trim();
      const badId = fullUuidError(ctx.toolName, "installationId", id);
      if (badId) return badId;
      const installation = await getInstallationDetail(access, id);
      return installation
        ? ok({ installation })
        : ok({
            error:
              "No live installation of the person has this id: list them without installationId.",
          });
    }
    // `deviceId` is an alias of `computerId`: a device's id answers its
    // computer (a blank one reads as not given).
    const named = await computerFromDeviceArgs(access, {
      computer: ctx.args.computerId,
      device: ctx.args.deviceId,
    });
    if (!named.ok) return ok({ error: named.error });
    const computerId = named.computer;
    const capabilityKey = ctx.args.capabilityKey?.trim();
    // The slug's shape is not in the schema: checked here.
    if (capabilityKey !== undefined && !SLUG.test(capabilityKey)) {
      return ok({
        error:
          "capabilityKey is a capability's catalog slug, e.g. media-transcribe.",
      });
    }
    const installations = await listInstallations(access, {
      ...(computerId ? { computerId } : {}),
      ...(capabilityKey ? { capabilityKey } : {}),
    });
    return ok({ installations });
  },
  synap_request_installation: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    // The slug's shape is not in the schema: checked here.
    const capabilityKey = ctx.args.capabilityKey.trim();
    if (!SLUG.test(capabilityKey))
      return ok({
        error:
          "capabilityKey is a capability's catalog slug, e.g. media-ffmpeg: find one with synap_run_capability market.search.",
      });
    // `device` is an alias of `computer`. One of the two is required, a
    // cross-field rule the schema does not carry (both are optional there):
    // a blank or missing pair is refused below with COMPUTER_REQUIRED and
    // the computers to choose from.
    const named = await computerFromDeviceArgs(
      AccessContext.agent({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId,
      }),
      { computer: ctx.args.computer, device: ctx.args.device }
    );
    if (!named.ok)
      return ok({ status: "refused", code: "BAD_DEVICE", error: named.error });
    const target = named.computer ?? "";
    const action = ctx.args.action ?? "install";
    // A blank version reads as not given.
    const version = ctx.args.version?.trim() || null;
    const caller = {
      userId: ctx.userId,
      agentUserId: ctx.agentUserId ?? null,
    };

    try {
      if (!target)
        return ok({
          status: "refused",
          code: "COMPUTER_REQUIRED",
          error:
            'Name where it goes: one of the person\'s computers (by name or id), or "pod".',
          computers: computerChoices(
            await listPersonsComputers(ctx.userId),
            await manifestFor(capabilityKey)
          ),
        });

      if (target.toLowerCase() === "pod") {
        if (action !== "install")
          return ok({
            error:
              "On the pod, ask only to install: a capability on the pod is updated or removed from the Marketplace.",
          });
        const out = await requestPodInstall({ ...caller, capabilityKey });
        if (out.status !== "refused") return ok(out);
        const { httpStatus: _s, manifest, ...answer } = out;
        return ok({
          ...answer,
          ...(out.reason === "RUNS_ON_COMPUTER"
            ? {
                computers: computerChoices(
                  await listPersonsComputers(ctx.userId),
                  manifest ?? null
                ),
              }
            : {}),
        });
      }

      const found = await findPersonsComputer(ctx.userId, target);
      if (found.status === "ambiguous") {
        const choices = computerChoices(
          found.computers,
          await manifestFor(capabilityKey)
        );
        const ids = new Set(found.candidates.map((c) => c.id));
        return ok({
          status: "refused",
          code: "AMBIGUOUS_COMPUTER",
          error: `"${target}" fits ${found.candidates.length} of the person's computers (${found.candidates.map((c) => c.name).join(", ")}): ask the person which one, then pass its id.`,
          candidates: choices.filter((c) => ids.has(c.id)),
          computers: choices,
        });
      }
      if (found.status === "not_found")
        return ok({
          status: "refused",
          code: "COMPUTER_NOT_FOUND",
          error: `None of the person's computers is named "${target}". Pick one below, or "pod".`,
          computers: computerChoices(
            found.computers,
            await manifestFor(capabilityKey)
          ),
        });

      const out = await requestInstallation({
        ...caller,
        computer: found.computer,
        capabilityKey,
        action,
        version,
        ...(ctx.args.settings ? { settings: ctx.args.settings } : {}),
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        ...(readReasoning(ctx.args)
          ? { reasoning: readReasoning(ctx.args) }
          : {}),
        fromCatalog: true,
      });
      if (out.status !== "refused") return ok(out);
      const { httpStatus: _s, manifest, ...answer } = out;
      return ok({
        ...answer,
        ...(out.code === "CANNOT_INSTALL"
          ? {
              computers: computerChoices(
                await listPersonsComputers(ctx.userId),
                manifest ?? null
              ),
            }
          : {}),
      });
    } catch (err) {
      // The catalog could not be read (unreachable, unsigned, retired): its
      // own words, which say what to do.
      if (err instanceof TRPCError) return ok({ error: err.message });
      throw err;
    }
  },
} satisfies McpHandlerMap;
