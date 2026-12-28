import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { perFile, scanDisk, type Matcher } from "./ratchet-base.js";
import { isSourcePath, REPO } from "./source-scope.js";
import {
  echoingMethodsOf,
  echoOnlyWrites,
  readEchoingRepos,
} from "./_lib/echo-only-writes.js";

/**
 * TRIPWIRE: a product write that only ECHOES is refused.
 *
 * A repository's `create` / `update` / `delete` appends an echo
 * (`emitCompleted`): it drives realtime, SSE and peer sync, and reaches no
 * reactor. The fact a person's automations, webhooks and search hear is OWED
 * (`oweEvent`, in the write's transaction). A door that calls an echoing
 * method and owes nothing in its function saved a row nobody was told about
 * (27 such doors were found on 2026-12; the catalog promised their type fans
 * out).
 *
 * The derived set of such calls, per file, must EQUAL `NAMED` (the shape of
 * `hand-wired-reactors-ratchet.test.ts`):
 *  - a NEW echo-only write fails until it owes its fact (the fix), or is named
 *    here with the reason nobody needs to hear it;
 *  - an entry whose count no longer matches fails, so a fixed door LEAVES the
 *    list and the list never vouches for code that is gone, and a second
 *    echo-only write added inside a named file is seen too.
 *
 * How it reads: `_lib/echo-only-writes.ts` (a TypeScript AST walk over the
 * non-test source, with the ratchet helpers' own walk, `scanDisk`). WHAT IT
 * DOES NOT SEE is stated there: a repository reached through an injected or
 * aliased name, an echoing class outside `packages/database/src/repositories`,
 * and which write of several in one function an owe belongs to (one owe
 * excuses every site of its outermost function).
 */

const REPOSITORIES = join(REPO, "packages/database/src/repositories");
const REPOS = readEchoingRepos(REPOSITORIES);

const matcher: Matcher = {
  // The repositories themselves call their own methods.
  scannedPath: (p) =>
    isSourcePath(p) && !p.startsWith("packages/database/src/repositories/"),
  countForms: (code): Record<string, number> => {
    const n = echoOnlyWrites(code, REPOS);
    return n > 0 ? { echoOnly: n } : {};
  },
  prefilter: ["Repository"],
};

/** Why a write that echoes and owes nothing may stay (the reason is checked at the site). */
const R = {
  SIBLING:
    "Fixed on branch chain/owe-goals-documents, which lands first: this entry leaves when main is merged.",
  SEED: "A seed or template body: the space or package install that writes it already owes its own fact.",
  MEMBER:
    "A space member: the catalog binds workspaceMember.* to the log (reach log), and the log row is written beside the write.",
  SECRET:
    "A server-held secret or internal key: nobody is to hear it, and its value must never reach a payload.",
  DERIVED:
    "A derived copy or mirror of something that already owes (a look, a start-page mirror, a projection): not a product change.",
  CURSOR:
    "A bookkeeping cursor (an item count, a run's own channel): nothing a person would react to.",
  CHANNEL:
    "The person's or a run's own channel, made on first use: the catalog logs channel traffic only (message.sent / message.received).",
  SCRIPT:
    "A script or one-off backfill, run by an operator: not a door a person acts through.",
  BACKING: "A backing document of a record: its parent write owes the fact.",
  BRIEF:
    "A template apply's ordering of the space brief: the template install owes the fact for the whole apply.",
  LAYOUT:
    "A project's layout stamped by a package install: the install is the event; only automations and webhooks hear project.update, and a layout is a look, not a change anyone acts on.",
} as const;

const NAMED: Record<string, { count: number; why: string }> = {
  "apps/api/src/startup/backfill-workspace-identity.ts": {
    count: 1,
    why: `${R.SCRIPT} a startup backfill of the space subtype, run once.`,
  },
  "packages/api/src/routers/entities/create.ts": {
    count: 1,
    why: `${R.SIBLING} entities.batchCreate.`,
  },
  "packages/api/src/services/synap-ai-ceiling.ts": {
    count: 1,
    why: `${R.SECRET} the pod's own Synap AI key, made on first use; racing first turns each make one and keep the oldest, so all but one are retired at once.`,
  },
  "packages/api/src/routers/hub-protocol/rest/packages.ts": {
    count: 1,
    why: R.LAYOUT,
  },
  "packages/api/src/routers/workspaces/accept-invite-for.ts": {
    count: 1,
    why: `${R.MEMBER} a person joining a space by invite.`,
  },
  "packages/api/src/routers/workspaces/definition-engine.ts": {
    count: 1,
    why: `${R.SEED} a definition's suggested relations.`,
  },
  "packages/api/src/routers/workspaces/invites.ts": {
    count: 7,
    why: `${R.MEMBER} invite acceptance, role changes and removal of space members.`,
  },
  "packages/api/src/routers/workspaces/template-door.ts": {
    count: 2,
    why: `${R.SEED} a template's entity bodies, set on entities the template create just made.`,
  },
  "packages/api/src/services/backups/destination-vault.ts": {
    count: 1,
    why: `${R.SECRET} a backup destination's credentials.`,
  },
  "packages/api/src/services/capabilities/marketplace-install.ts": {
    count: 1,
    why: R.LAYOUT,
  },
  "packages/api/src/services/capabilities/set-capability-renderer.ts": {
    count: 1,
    why: `${R.DERIVED} a space's chosen look for a capability.`,
  },
  "packages/api/src/services/captures/structure-capture-again.ts": {
    count: 1,
    why: `${R.BACKING} the raw capture document's run bookkeeping.`,
  },
  "packages/api/src/services/definition-seeds.ts": {
    count: 2,
    why: `${R.SEED} a definition's seed entities and relations.`,
  },
  "packages/api/src/services/event-sync/migrate-gcal-events.ts": {
    count: 1,
    why: `${R.SCRIPT} a one-off migration of calendar events.`,
  },
  "packages/api/src/services/extensions/switch.ts": {
    count: 2,
    why: "The space's own lists (its home view and settings), edited inside applyExtensionSwitch, which owes workspace.update in the same transaction: all three callers call oweSpaceUpdate.",
  },
  "packages/api/src/services/hub-integration-registration.ts": {
    count: 1,
    why: `${R.SECRET} the key store is injected: callers pass owingKeyStore (api-keys, setup/service, machine-connect, agent-identity). Known gap, left on purpose: app-person-token.ts mints a short-lived pod-app token on every refresh and does not owe apiKey.create.`,
  },
  "packages/api/src/services/installations/locations.ts": {
    count: 1,
    why: `${R.CURSOR} the engine stamp of an existing library, re-pointed when the tool behind it changes.`,
  },
  "packages/api/src/services/intake/stage-intake-source.ts": {
    count: 1,
    why: `${R.BACKING} the staged source document's plan keys.`,
  },
  "packages/api/src/services/libraries/add.ts": {
    count: 1,
    why: `${R.CURSOR} a library's item count after an add.`,
  },
  "packages/api/src/services/messaging/open-process-channel.ts": {
    count: 1,
    why: `${R.CHANNEL} a run's own channel.`,
  },
  "packages/api/src/services/profiles/set-profile-renderer.ts": {
    count: 1,
    why: `${R.DERIVED} a space's chosen look for a kind.`,
  },
  "packages/api/src/services/proposals/materialize-approved-document.ts": {
    count: 1,
    why: `${R.SIBLING} the approved-document materializer.`,
  },
  "packages/api/src/services/reactions/welcome-import-effect.ts": {
    count: 1,
    why: `${R.CHANNEL} the person's own chat channel.`,
  },
  "packages/api/src/services/rules/template-rules.ts": {
    count: 1,
    why: `${R.BRIEF} the brief's rule order.`,
  },
  "packages/api/src/services/sharing/share-service.ts": {
    count: 1,
    why: `${R.MEMBER} removeGuest: the catalog binds projectMember.delete to the log (reach log) and the log row is written beside the removal.`,
  },
  "packages/api/src/services/skills/template-skills.ts": {
    count: 1,
    why: `${R.BRIEF} the brief's skill order.`,
  },
  "packages/api/src/services/workspace-projection-service.ts": {
    count: 1,
    why: `${R.DERIVED} the public projection copy of a space.`,
  },
  "packages/api/src/services/workspace-start-page.ts": {
    count: 1,
    why: `${R.DERIVED} the retired start-page mirror, only removed.`,
  },
  "packages/api/src/utils/store-entity-source-blob.ts": {
    count: 3,
    why: `${R.BACKING} a source file's document and the sourceFile properties set right after the entity's own create (which owes); the discard removes a document nobody had linked.`,
  },
  "packages/database/src/services/entity-body-service.ts": {
    count: 4,
    why: `${R.BACKING} its callers (entities.create, template-door, capture, hub entities) and the thing an upload becomes (routers/file-upload.ts) owe the parent fact; bytes stored with no thing are not a page a person wrote.`,
  },
  "packages/database/src/services/entity-merge-service.ts": {
    count: 3,
    why: `${R.BACKING} facet moves inside a merge or unmerge: entities/entity-merge.ts and the revert in routers/proposals.ts owe entity.update for both, in the same transaction.`,
  },
  "packages/database/src/services/team-person-bridge.ts": {
    count: 2,
    why: `${R.MEMBER} the silent bridge from a space member to a person record, best effort and never reported.`,
  },
  "packages/database/src/utils/claim-document-revision.ts": {
    count: 1,
    why: `${R.SIBLING} a document's new revision: the document doors own that fact (chain/owe-goals-documents for documents.ts and the materializer).`,
  },
  "packages/database/src/utils/materialize-entity.ts": {
    count: 1,
    why: `${R.BACKING} its callers owe entity.create (uploads, feed items, repeats, automation output, the materializer job); routers/devplane.ts is a provisioning seed.`,
  },
  "packages/database/src/utils/reconcile-workspace-from-definition.ts": {
    count: 7,
    why: `${R.SEED} the reconcile of a space from its definition, run by the template apply or install, which owes.`,
  },
  "packages/database/src/utils/template-names.ts": {
    count: 2,
    why: `${R.SEED} a template apply's renaming of its own space.`,
  },
  "packages/database/src/utils/template-state.ts": {
    count: 1,
    why: `${R.SEED} the template version stamp of a space.`,
  },
  "packages/jobs/src/utils/post-run-summary.ts": {
    count: 1,
    why: `${R.CHANNEL} an automation's run channel.`,
  },
  "packages/jobs/src/workers/crm-daily-digest.ts": {
    count: 1,
    why: `${R.CHANNEL} the person's own chat channel.`,
  },
  "packages/jobs/src/workers/entity-extract-worker.ts": {
    count: 1,
    why: `${R.CHANNEL} the person's feed channel.`,
  },
  "packages/jobs/src/workers/materializer.ts": {
    count: 1,
    why: `${R.BACKING} a facet detach inside the approved write's commit(), which owes the fact in the same transaction (materialize-commit.ts).`,
  },
};

describe("every echo-only product write is named, with its reason", () => {
  it("reads the echoing methods and the call sites, and says so on a sample", () => {
    const repoSource = `
      export class RelationRepository extends BaseRepository {
        async create(d) { await this.emitCompleted("create", d); return d; }
        async rotate(d) { return this.create(d); }
        async read(id) { return id; }
      }
      export class WorkspaceRepository extends BaseRepository {
        async update(d) { await this.emitWorkspaceCompleted("update", d); }
      }
      export class ProjectMemberRepository {
        async add(d) { await this.eventRepo.append({}); }
      }`;
    const repos = echoingMethodsOf(repoSource);
    expect(
      Object.fromEntries(
        Object.entries(repos).map(([k, v]) => [k, [...v].sort()])
      )
    ).toEqual({
      RelationRepository: ["create", "rotate"],
      WorkspaceRepository: ["update"],
      ProjectMemberRepository: ["add"],
    });
    const sample = `
      async function bare(db) {
        const repo = new RelationRepository(db, events);
        await repo.create(x);
        await new ProjectMemberRepository(db, events).add(y);
        await repo.read(1);
      }
      async function owes(db) {
        await new RelationRepository(db, events).create(x);
        await oweEvent(tx, f);
      }
      async function receipts(db, fact) {
        await new RelationRepository(db, events).create(x, u, fact);
      }
      async function nested(db) {
        await db.transaction(async (tx) => {
          await new WorkspaceRepository(tx, e).update(z);
        });
        await oweEvent(db, f);
      }
      function typed(repo: Pick<RelationRepository, "create">) {
        return repo.create(x);
      }
      // new RelationRepository(db).create(x)
    `;
    expect(echoOnlyWrites(sample, repos)).toBe(3);
  });

  it("derives the repositories it guards", () => {
    for (const [cls, method] of [
      ["RelationRepository", "create"],
      ["RelationRepository", "delete"],
      ["ProjectMemberRepository", "add"],
      ["ApiKeyRepository", "create"],
      ["ViewRepository", "update"],
      ["WorkspaceRepository", "update"],
      ["EntityRepository", "update"],
    ] as const) {
      expect(REPOS[cls]?.has(method), `${cls}.${method}`).toBe(true);
    }
  });

  it("every entry names a count and a reason", () => {
    for (const [file, e] of Object.entries(NAMED)) {
      expect(e.count, file).toBeGreaterThan(0);
      expect(e.why.trim().length, file).toBeGreaterThan(10);
    }
  });

  it("the list is exact: nothing unknown, nothing stale", () => {
    const found = scanDisk(REPO, matcher);
    expect(found.visited).toBeGreaterThan(1000);
    const actual = Object.fromEntries(perFile(found.counts));
    const named = Object.fromEntries(
      Object.entries(NAMED).map(([f, e]) => [f, e.count])
    );
    const unknown = Object.entries(actual)
      .filter(([f, n]) => named[f] !== n)
      .map(([f, n]) => `${f}: ${n} (named: ${named[f] ?? "not named"})`);
    const stale = Object.keys(named)
      .filter((f) => actual[f] === undefined)
      .map((f) => `${f}: named ${named[f]}, none found`);
    expect(
      [...unknown, ...stale],
      'A write that saves a row and only echoes reaches no automation, webhook or search. Owe its fact in the write\'s transaction (oweEvent, delivery: "full"; see packages/api/src/services/entities/entity-fact.ts and links/relation-fact.ts) and let the echo share its id; or name the file in NAMED with the reason no one needs to hear it. A fixed file leaves NAMED.'
    ).toEqual([]);
  });
});
