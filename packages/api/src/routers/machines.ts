/**
 * Machines router — Connected › Computers (MACHINE-IDENTITY-PLAN W5).
 *
 * A computer is an agent user of type `machine` that the person approved on
 * `/device`. This router is the person's view of THEIR computers (and, for a
 * pod admin, `adminList` — everyone's) and the acts on one: rename, set its
 * key lifetime, "Runs scripts", "Installs from the pod", whose computer it is,
 * add an agent from a template (`addAgent`, the computer picks it up),
 * update its Synap CLI (`updateCli`) or let it do so itself (`setAutoUpdate`),
 * the folders whose project settings its runs may load (`setTrustedFolders`),
 * revoke (which revokes the keys of every agent it hosts and of every
 * installation on it — `revokeMachine`, the one door).
 *
 * Every mutation is a PERSON's, signed in: a key — a computer's own, or an
 * agent's — never renames, re-times or revokes a computer (the same rule as
 * `apiKeys.setGrants` and the device decision). Ownership is read off the
 * LOADED row (`created_by_user_id`), never off the request; a pod admin may
 * manage any computer.
 *
 * Rotation is not a procedure: a computer's new key can only reach the
 * computer through the device flow (`synap pods reconnect` on it), which
 * offers the same computer and replaces its key.
 */

import { presenceInput } from "../utils/presence-input.js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  router,
  protectedProcedure,
  podAdminProcedure,
  credentialProcedure,
} from "../trpc.js";
import { auditLog } from "../utils/audit-log.js";
import {
  assertSignedInPerson,
  isSignedInPerson,
} from "../utils/signed-in-person.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { COMPUTER_BELONGS_TO } from "@synap-core/types/computers";
import {
  AGENT_TEMPLATE_SLUG,
  AGENT_WRITE_MODES,
  TRUSTED_FOLDERS_MAX,
  WORK_PROTOCOLS,
  isTrustedFolderPath,
} from "@synap-core/types/agents";
import { queueCliUpdate } from "../services/host-jobs/host-jobs.js";
import { addAgentToComputer } from "../services/agent-add.js";
import { loadInstalledAgentTemplates } from "../services/agent-templates/installed.js";
import type { AgentAddRefusal } from "@synap-core/types/host-jobs";
import {
  revokeMachine,
  setMachineBelongsTo,
} from "../services/machine-connect.js";
import {
  listAllMachines,
  listMachines,
  loadHostRunnerKeyHolders,
  loadManageableMachine,
  renameMachine,
  setMachineAutoUpdate,
  setMachineHostsServices,
  setMachineOwnKeyTtlDays,
  setMachineRunsScripts,
  setMachineTakes,
  setMachineTrustedFolders,
  setMachineWakesAgents,
} from "../services/machine-roster.js";

const MANAGE_COMPUTER_SIGNED_IN = "Manage a computer while signed in.";

/**
 * What a key is told when it tries to add an agent: an AI never adds one
 * here, it asks through `agent/connect` (decision 810fc5ef).
 */
export const ADD_AGENT_SIGNED_IN =
  "Adding an agent to a computer is a person's act, signed in. An AI asks for one through an agent/connect request (POST /api/hub/setup/agent, `synap agents add`), which the person approves.";

const MachineIdShape = z.string().min(1).max(200);

/** Why `machines.updateCli` refused a click, typed (`cause.reasonCode`). */
export const CLI_UPDATE_REFUSALS = ["installs_off", "no_owner"] as const;
export type CliUpdateRefusal = (typeof CLI_UPDATE_REFUSALS)[number];

export const machinesRouter = router({
  /** Your computers, newest first, each with its key's state and its agents. */
  list: protectedProcedure.query(({ ctx }) => listMachines(ctx.userId)),

  /**
   * EVERY member's computers, each with its owner — the Pod Console's
   * Access › Computers. Pod admin only: `list` stays the owner-floored door
   * (the desktop's Connected › Computers and the console's "My computers").
   * The acts stay on `rename` / `setKeyTtl` / `revoke`, which already let a
   * pod admin manage any computer (`loadManageableMachine`).
   */
  adminList: podAdminProcedure.query(() => listAllMachines()),

  rename: credentialProcedure
    .input(
      z.object({
        machineId: MachineIdShape,
        name: z.string().trim().min(1).max(80),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      await renameMachine(machine.id, input.name);
      void auditLog({
        subjectType: "user",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_rename", from: machine.name, to: input.name },
      });
      return { status: "renamed" as const };
    }),

  /** The computer's own key lifetime; `null` = follow the pod default. */
  setKeyTtl: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        machineId: MachineIdShape,
        keyTtlDays: z.number().int().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      await setMachineOwnKeyTtlDays(machine.id, input.keyTtlDays);
      void auditLog({
        subjectType: "user",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_key_ttl", keyTtlDays: input.keyTtlDays },
      });
      return { status: "updated" as const };
    }),

  /**
   * "Runs scripts" (code-runtime B0): this computer may lease its person's
   * box runs (`/box-runs/*`, scope `box.runner` on its key). A person's act,
   * signed in, like rename; turning it on widens what the computer's key may
   * do, so it rides the same gate as revoke.
   */
  setRunsScripts: credentialProcedure
    .input(presenceInput)
    .input(z.object({ machineId: MachineIdShape, enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, runsScripts: input.enabled },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      const { keysUpdated } = await setMachineRunsScripts(
        machine.id,
        input.enabled
      );
      void auditLog({
        subjectType: "apiKey",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: {
          kind: "machine_runs_scripts",
          enabled: input.enabled,
          keysUpdated,
        },
      });
      return { status: "updated" as const, runsScripts: input.enabled };
    }),

  /**
   * "Wakes agents" (plan v2 slice 4): the pod may count on this computer's
   * waker (`synap waker`) to start its agents when work is handed to them. A
   * person's act, signed in, like "Runs scripts": turning it on lets a
   * process on this computer start programs for the pod, so it rides the same
   * gate. Off takes effect at the waker's next poll.
   */
  setWakesAgents: credentialProcedure
    .input(presenceInput)
    .input(z.object({ machineId: MachineIdShape, enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, wakesAgents: input.enabled },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      await setMachineWakesAgents(machine.id, input.enabled);
      void auditLog({
        subjectType: "apiKey",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_wakes_agents", enabled: input.enabled },
      });
      return { status: "updated" as const, wakesAgents: input.enabled };
    }),

  /**
   * "Takes" (decision a47cab7b): the work this computer takes, by work
   * protocol (`code`, `work-folder`); `null` = every protocol, the default.
   * A person's act, signed in, governed and audited like "Wakes agents": it
   * decides which hand-offs to its agents the pod refuses before asking.
   */
  setTakes: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        machineId: MachineIdShape,
        takes: z.array(z.enum(WORK_PROTOCOLS)).min(1).nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const takes = input.takes
        ? WORK_PROTOCOLS.filter((p) => input.takes!.includes(p))
        : null;
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, takes },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      await setMachineTakes(machine.id, takes);
      void auditLog({
        subjectType: "apiKey",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_takes", takes },
      });
      return { status: "updated" as const, takes };
    }),

  /**
   * "Update automatically" (plan d8d386c6 §2): when the pod says its CLI is
   * below the minimum, the computer updates it itself. A person's act,
   * signed in, governed and audited like "Installs from the pod": turning it
   * on lets the computer install software on itself unasked.
   */
  setAutoUpdate: credentialProcedure
    .input(presenceInput)
    .input(z.object({ machineId: MachineIdShape, enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, autoUpdate: input.enabled },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      await setMachineAutoUpdate(machine.id, input.enabled);
      void auditLog({
        subjectType: "apiKey",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_auto_update", enabled: input.enabled },
      });
      return { status: "updated" as const, autoUpdate: input.enabled };
    }),

  /**
   * Trusted folders (plan d8d386c6 §3): the folders the person ADDS to what
   * the computer trusts (its worker always trusts the folder it starts in and
   * its work root). A run started inside a trusted folder loads that
   * folder's project settings (its hooks, its MCP servers); anywhere else it
   * runs isolated from them. `[]` = none added. A person's act, signed in,
   * governed and audited like "Takes": a folder trusted lets code in it run
   * with the person's sign-in.
   */
  setTrustedFolders: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        machineId: MachineIdShape,
        folders: z
          .array(
            z.string().refine(isTrustedFolderPath, {
              message:
                "A trusted folder is a full path: it starts with / or ~/, with no ..",
            })
          )
          .max(TRUSTED_FOLDERS_MAX),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const folders = [...new Set(input.folders)];
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, trustedFolders: folders },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      await setMachineTrustedFolders(machine.id, folders);
      void auditLog({
        subjectType: "apiKey",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_trusted_folders", trustedFolders: folders },
      });
      return { status: "updated" as const, trustedFolders: folders };
    }),

  /**
   * "Update now" (plan d8d386c6 §2): queue ONE `cli_update` host job; the
   * computer's runner waits for its running work (30 min at most), installs
   * the newest Synap CLI and restarts. Checked by
   * the version the computer's next poll says (`cliUpdate` on the roster).
   * A person's act, signed in, governed and audited; it needs a live key
   * that may run host jobs ("Installs from the pod"), else it is refused
   * `installs_off` and the page shows the command to run by hand.
   */
  updateCli: credentialProcedure
    .input(presenceInput)
    .input(z.object({ machineId: MachineIdShape }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      if (!machine.createdByUserId)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This computer has no person: it cannot be updated from here.",
          cause: { reasonCode: "no_owner" satisfies CliUpdateRefusal },
        });
      if (!(await loadHostRunnerKeyHolders([machine.id])).has(machine.id))
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            'Turn on "Installs from the pod" for this computer, or run `synap update` on it.',
          cause: { reasonCode: "installs_off" satisfies CliUpdateRefusal },
        });
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, cliUpdate: true },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      const queued = await queueCliUpdate({
        machineUserId: machine.id,
        ownerUserId: machine.createdByUserId,
      });
      void auditLog({
        subjectType: "apiKey",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_cli_update", jobId: queued.jobId },
      });
      return { status: queued.status, jobId: queued.jobId };
    }),

  /**
   * "Installs from the pod" (installations, 0409): this computer may lease the host
   * jobs of the installations on itself (`/host-jobs/*`, scope `host.runner`
   * on its key): install, update and remove software, run provider ops and
   * hosted verbs. The sibling of "Runs scripts", governed the same way: a
   * person's act, signed in; turning it on widens what the computer's key may
   * do, so it rides the same gate.
   */
  setHostsServices: credentialProcedure
    .input(presenceInput)
    .input(z.object({ machineId: MachineIdShape, enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, hostsServices: input.enabled },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      const { keysUpdated } = await setMachineHostsServices(
        machine.id,
        input.enabled
      );
      void auditLog({
        subjectType: "apiKey",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: {
          kind: "machine_hosts_services",
          enabled: input.enabled,
          keysUpdated,
        },
      });
      return { status: "updated" as const, hostsServices: input.enabled };
    }),

  /**
   * The agent templates installed on this pod, by name: what "Add agent"
   * offers (`addAgent` takes one's slug). Pod-wide catalog rows, the lean
   * fields a picker names them by; the computer checks its program is there
   * when it runs the add.
   */
  agentTemplates: protectedProcedure.query(async () =>
    (await loadInstalledAgentTemplates())
      .map((t) => ({ slug: t.slug, name: t.name, harness: t.harness }))
      .sort((a, b) => a.name.localeCompare(b.name))
  ),

  /**
   * Add an agent from a template to this computer (founder decision 6d3306dd:
   * no terminal). The person's click IS the approval: the agent is made on the
   * computer and ONE `agent_add` host job is queued; the computer collects the
   * agent's key once while it runs it (`POST /host-jobs/:id/agent-key`). A
   * second click while the job waits returns it. Signed in, with proof of
   * presence (it makes a credential); a key is refused, the `agent/connect`
   * path named. Their own computer only, a pod admin included.
   */
  addAgent: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        machineId: MachineIdShape,
        templateSlug: z.string().regex(AGENT_TEMPLATE_SLUG).max(100),
        role: z.string().trim().min(1).max(100).nullish(),
        writeMode: z.enum(AGENT_WRITE_MODES).nullish(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!isSignedInPerson(ctx))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: ADD_AGENT_SIGNED_IN,
          cause: { reasonCode: "not_signed_in" satisfies AgentAddRefusal },
        });
      return addAgentToComputer({
        personId: ctx.userId,
        machineId: input.machineId,
        templateSlug: input.templateSlug,
        role: input.role ?? null,
        writeMode: input.writeMode ?? null,
      });
    }),

  /**
   * Whose computer it is (0388): the person's own, an agent's box, or shared.
   * A person's act, signed in, like rename. Setting "an agent's" widens what
   * the box may do later (a person's auto rule for an agent on it is also
   * written for the computer, host-seed.ts), so it rides the same gate as
   * `setRunsScripts`; leaving it takes back every seeded approval.
   */
  setBelongsTo: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        machineId: MachineIdShape,
        belongsTo: z.enum(COMPUTER_BELONGS_TO),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "update",
        data: { machineUserId: machine.id, belongsTo: input.belongsTo },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };
      const { seedsRevoked } = await setMachineBelongsTo(
        machine.id,
        input.belongsTo
      );
      void auditLog({
        subjectType: "user",
        action: "update",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: {
          kind: "machine_belongs_to",
          belongsTo: input.belongsTo,
          seedsRevoked,
        },
      });
      return {
        status: "updated" as const,
        belongsTo: input.belongsTo,
        seedsRevoked,
      };
    }),

  /**
   * Revoke a computer: its keys AND its agents' keys stop working now. The
   * computer and its agents stay listed with their history; `synap init` on
   * that machine can connect it again (the device flow offers to reuse it).
   */
  revoke: credentialProcedure
    .input(z.object({ machineId: MachineIdShape }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, MANAGE_COMPUTER_SIGNED_IN);
      const machine = await loadManageableMachine(
        input.machineId,
        ctx.userId,
        await isPodAdmin(ctx.userId)
      );
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "apiKey",
        action: "delete",
        data: { machineUserId: machine.id },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };

      const revokedKeys = await revokeMachine({
        machineUserId: machine.id,
        by: ctx.userId,
        reason: "Computer revoked",
      });
      void auditLog({
        subjectType: "apiKey",
        action: "revoke",
        phase: "completed",
        subjectId: machine.id,
        userId: ctx.userId,
        workspaceId: null,
        data: { kind: "machine_revoke", revokedKeys },
      });
      return { status: "revoked" as const, revokedKeys };
    }),
});
