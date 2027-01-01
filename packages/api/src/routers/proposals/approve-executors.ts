/**
 * Approve executors — thin aggregator. Each domain's `registerProposalExecutor`
 * calls live in `./executors/<domain>.ts`, grouped by the `${targetType}/${
 * proposalType}` key prefix (document/*, channel/*, entity/* + facet/*,
 * property_def/*, focus_session/*, project/*, view/*, profile/*, skill/*,
 * tool/*, automation/*, playbook/*, cell/define, workspace/*, messaging.*,
 * capability.*, provider.action). Shared header helpers (`reportApproved`,
 * `dispatchExternalOnce`) live in `./executors/shared.ts` — a leaf module.
 *
 * Each `execute()` body is the VERBATIM branch body from the old flat
 * if-chain in proposals.ts (same caller construction, same db updates, same
 * `emitProposalReviewed`/`reportProposalOutcome` calls in the same position,
 * same returns, same idempotency guards). Behaviour is identical — the only
 * change is the dispatch mechanism (registry lookup vs. if-ladder), and now
 * the FILE the registration call lives in.
 *
 * Registration runs once, from `registerApproveExecutors()` in proposals.ts,
 * which passes module-scope helpers via `deps` so the bodies stay verbatim
 * without a circular import. Registration ORDER does not affect resolution
 * (the registry is a Map keyed by exact `${targetType}/${proposalType}`, with
 * the wildcard catch-all key checked only after both exact lookups miss — see
 * `execution-registry.ts#resolve`), but the catch-all is still registered
 * LAST here to keep that invariant obvious at a glance.
 */

import { registerDocumentExecutors } from "./executors/document.js";
import { registerChannelExecutors } from "./executors/channel.js";
import { registerEntityExecutors } from "./executors/entity.js";
import { registerEntityTransitionExecutors } from "./executors/entity-transition.js";
import { registerPropertyDefExecutors } from "./executors/property-def.js";
import { registerFocusSessionExecutors } from "./executors/focus-session.js";
import { registerFocusSessionOrchestrateExecutor } from "./executors/focus-session-orchestrate.js";
import { registerDevApprovalExecutors } from "./executors/dev-approval.js";
import { registerObservationAcceptExecutors } from "./executors/observation-accept.js";
import { registerProjectExecutors } from "./executors/project.js";
import { registerViewExecutors } from "./executors/view.js";
import { registerWhiteboardExecutors } from "./executors/whiteboard.js";
import { registerProfileExecutors } from "./executors/profile.js";
import { registerSkillExecutors } from "./executors/skill.js";
import { registerToolExecutors } from "./executors/tool.js";
import { registerRoleExecutors } from "./executors/role.js";
import { registerArtifactExecutors } from "./executors/artifact.js";
import { registerKnowledgeKeyExecutors } from "./executors/knowledge-key.js";
import { registerRuleExecutors } from "./executors/rule.js";
import { registerAutomationExecutors } from "./executors/automation.js";
import { registerPlaybookExecutors } from "./executors/playbook.js";
import { registerPlaybookStageGateExecutors } from "./executors/playbook-stage-gate.js";
import { registerTrackExecutors } from "./executors/track.js";
import { registerLinkExecutors } from "./executors/link.js";
import { registerSurfaceExecutors } from "./executors/surface.js";
import { registerProjectFilingExecutors } from "./executors/project-filing.js";
import { registerLibraryExecutors } from "./executors/library.js";
import { registerShareExecutors } from "../../services/sharing/share-executors.js";
import { registerCellExecutors } from "./executors/cell.js";
import { registerWorkspaceExecutors } from "./executors/workspace.js";
import { registerMessagingExecutors } from "./executors/messaging.js";
import { registerConnectionExecutors } from "./executors/connection.js";
import { registerCapabilityCredentialExecutors } from "./executors/capability-credential.js";
import { registerInstallationExecutors } from "./executors/installations.js";
import { registerCapabilityExecutors } from "./executors/capability.js";
import { registerPackageUpdateExecutors } from "./executors/package-update.js";
import { registerProviderExecutors } from "./executors/provider.js";
// NB: distinct from `provider.js` above — that one dispatches external
// connector HTTP actions (`provider.action`). This one materializes AI MODEL
// provider config (`aiProvider/*`). Same English word, unrelated doors.
import { registerAiProviderExecutors } from "./executors/ai-provider.js";
import { registerWidgetExecutors } from "./executors/widget.js";
import { registerPodHygieneExecutors } from "./executors/pod-hygiene.js";
import { registerVaultExecutors } from "./executors/vault.js";
import { registerWebhookExecutors } from "./executors/webhook.js";
import { registerAutomationSendExecutors } from "./executors/automation-send.js";
import { registerAppExecutors } from "./executors/app.js";
import { registerAgentExecutors } from "./executors/agent.js";
import { registerAgentDutyExecutors } from "./executors/agent-duty.js";
import { registerPersonalityExecutors } from "./executors/personality.js";
import { registerTrustedIssuerExecutors } from "./executors/trusted-issuer.js";
import { registerCatchAllExecutor } from "./executors/catch-all.js";

let registered = false;

/**
 * Register every approve executor exactly once (idempotent — safe to call from
 * multiple import sites). Called at module load by proposals.ts.
 */
export function registerApproveExecutors(): void {
  if (registered) return;
  registered = true;

  registerDocumentExecutors();
  registerChannelExecutors();
  registerEntityExecutors();
  registerEntityTransitionExecutors();
  registerPropertyDefExecutors();
  registerFocusSessionExecutors();
  registerFocusSessionOrchestrateExecutor();
  registerDevApprovalExecutors();
  registerObservationAcceptExecutors();
  registerProjectExecutors();
  registerViewExecutors();
  registerWhiteboardExecutors();
  registerProfileExecutors();
  registerSkillExecutors();
  registerToolExecutors();
  registerRoleExecutors();
  registerArtifactExecutors();
  registerKnowledgeKeyExecutors();
  registerRuleExecutors();
  registerAutomationExecutors();
  registerPlaybookExecutors();
  registerPlaybookStageGateExecutors();
  registerTrackExecutors();
  registerLinkExecutors();
  registerSurfaceExecutors();
  registerProjectFilingExecutors();
  registerLibraryExecutors();
  // `share/create` (share + publish, Sites W2/W5a). Idempotent: `routers/shares.ts`
  // also registers it at module load; this line makes approval coverage
  // independent of that import chain.
  registerShareExecutors();
  registerCellExecutors();
  registerWorkspaceExecutors();
  registerMessagingExecutors();
  registerCapabilityCredentialExecutors();
  registerConnectionExecutors();
  registerInstallationExecutors();
  registerCapabilityExecutors();
  registerPackageUpdateExecutors();
  registerProviderExecutors();
  registerAiProviderExecutors();
  registerWidgetExecutors();
  registerPodHygieneExecutors();
  registerVaultExecutors();
  registerWebhookExecutors();
  registerAutomationSendExecutors();
  registerAppExecutors();
  registerAgentExecutors();
  registerAgentDutyExecutors();
  registerPersonalityExecutors();
  registerTrustedIssuerExecutors();
  // Wildcard catch-all — registered LAST (see module docstring).
  registerCatchAllExecutor();
}
