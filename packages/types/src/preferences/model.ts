/**
 * User preferences on the wire — the `user_preferences` row and the shapes of
 * its JSONB columns.
 *
 * The JSONB shapes are declared HERE, once: `@synap/database` imports them to
 * type its columns and re-exports them. The row itself is inferred from the
 * drizzle table on the pod side; it is declared here and the database proves
 * it equal (`packages/database/src/wire-parity/preferences.ts`). Pure types:
 * nothing from the database package.
 */

import type { ConsoleViewAs } from "../console/index.js";
import type { ReviewPreferences } from "../proposals/review-package.js";

export interface CustomTheme {
  colors?: {
    primary?: string;
    accent?: string;
    background?: string;
    border?: string;
    text?: string;
  };
  spacing?: {
    small?: string;
    medium?: string;
    large?: string;
  };
  radii?: {
    small?: string;
    medium?: string;
    large?: string;
  };
  animations?: {
    enabled?: boolean;
    speed?: "slow" | "normal" | "fast";
  };
}

export interface DefaultTemplates {
  [entityType: string]: string; // entityType -> templateId
}

export interface CustomEntityType {
  id: string;
  name: string;
  icon: string;
  color: string;
  metadataSchema: Record<string, any>;
}

export interface EntityMetadataSchemas {
  [entityType: string]: Record<string, any>;
}

/** How to open entity detail when user clicks an entity (workspace-wide) */
export type EntityOpenMode = "floating" | "side" | "modal";

export interface UIPreferences {
  sidebarCollapsed?: boolean;
  panelPositions?: Record<string, { x: number; y: number }>;
  lastActiveView?: string;
  compactMode?: boolean;
  fontSize?: string;
  animations?: boolean;
  defaultView?: "list" | "grid" | "timeline";
  /** Where to open entity detail: floating panel (default), side panel, or modal */
  entityOpenMode?: EntityOpenMode;
  /**
   * How the person reviews what agents propose (founder B-4): the grouping and
   * each package's layout. Absent = never chosen — Review opens by package and
   * the onboarding step offers the choice once.
   */
  review?: ReviewPreferences;
  /**
   * The level the person views the console as (decision 7020a986, 29 Dec
   * 2026): their own or one below. Read by `readViewAs` / `consoleViewFor`
   * (`@synap-core/types/console`).
   */
  console?: ConsoleViewPreferences;
  /**
   * The setup offers the person answered "Not now" to (founder, 29 Dec 2026,
   * decision 6fa8eb11): offer keys `kind:id` / `kind:slug`, newest last, at
   * most 500. Written by `connectors.declineSetupOffers`; `setupOffers` leaves
   * them out.
   */
  declinedSetupOffers?: string[];
  /**
   * When the Control Plane told this pod it recorded the person's Synap Cloud
   * access itself, at their invite's acceptance (ISO instant). Written by the
   * accept door; the invite's Done screen hides "Link Synap Cloud" when set.
   * Absent = unknown: the step is offered.
   */
  cloudLinkRecordedAt?: string;
}

/** `uiPreferences.console`: the person's own "View as" choice. */
export interface ConsoleViewPreferences {
  viewAs?: ConsoleViewAs;
  /** The older owner switch; only an explicit `false` still means something. */
  showOperations?: boolean;
}

export interface GraphPreferences {
  forceSettings?: {
    linkDistance?: number;
    chargeStrength?: number;
    alphaDecay?: number;
    velocityDecay?: number;
  };
  defaultFilters?: {
    entityTypes?: string[];
    relationTypes?: string[];
  };
  zoom?: number;
  pan?: { x: number; y: number };
  showMinimap?: boolean;
}

/** `user_preferences.intelligence_service_preferences`. */
export interface IntelligenceServicePreferences {
  default?: string;
  chat?: string;
  analysis?: string;
  defaultCompanionAgentId?: string;
}

/** The most repositories one grant names (the door refuses more). */
export const GITHUB_GRANT_MAX_REPOSITORIES = 20;

/** GitHub's host: the one code host a grant names today. */
export const GITHUB_HOST = "github.com";

/** One repository on its code host. */
export interface CodeRepo {
  /** The code host (`github.com`). */
  host: string;
  /** The repository on that host (`owner/name`). */
  repo: string;
}

/**
 * `user_preferences.agent_code_push` (0591, Plan 3 D1): the person lets their
 * agents push code from their computers, through a token the pod hands to one
 * live claimed run at a time (`POST /api/hub/focus-sessions/:id/code-pass`).
 * Null = not allowed. Written only by the person-only door
 * (`preferences.setAgentCodePush`); an agent never grants it.
 */
export interface AgentCodePushGrant {
  /** The repositories agents may push to, 1 to 20. */
  repos: CodeRepo[];
  /** When the person allowed it (ISO). */
  grantedAt: string;
}

/**
 * `user_preferences.agent_github_push` (0539): the grant before it named a
 * code host. Written beside {@link AgentCodePushGrant}; the later of the two
 * is the person's word.
 */
export interface AgentGithubPushGrant {
  /** The repositories (`owner/name`) agents may push to, 1 to 20. */
  repositories: string[];
  /** When the person allowed it (ISO). */
  grantedAt: string;
}

/** A `user_preferences` row, as the pod reads it. */
export interface UserPreference {
  userId: string;
  theme: string;
  customTheme: CustomTheme | null;
  defaultTemplates: DefaultTemplates | null;
  customEntityTypes: CustomEntityType[] | null;
  entityMetadataSchemas: EntityMetadataSchemas | null;
  uiPreferences: UIPreferences;
  graphPreferences: GraphPreferences;
  intelligenceServicePreferences: IntelligenceServicePreferences;
  onboardingCompleted: boolean;
  onboardingStep: string | null;
  homeLastSeenAt: Date | null;
  /** The agent that orchestrates this person's work; null = Synap AI (0534). */
  orchestratorAgentId: string | null;
  /** Agents may push to these repositories; null = not allowed (0591). */
  agentCodePush: AgentCodePushGrant | null;
  /** The same grant before it named a code host (0539). */
  agentGithubPush: AgentGithubPushGrant | null;
  updatedAt: Date;
}

/** A `user_preferences` row, as the pod inserts it. */
export interface NewUserPreference {
  userId: string;
  theme?: string;
  customTheme?: CustomTheme | null;
  defaultTemplates?: DefaultTemplates | null;
  customEntityTypes?: CustomEntityType[] | null;
  entityMetadataSchemas?: EntityMetadataSchemas | null;
  uiPreferences?: UIPreferences;
  graphPreferences?: GraphPreferences;
  intelligenceServicePreferences?: IntelligenceServicePreferences;
  onboardingCompleted?: boolean;
  onboardingStep?: string | null;
  homeLastSeenAt?: Date | null;
  orchestratorAgentId?: string | null;
  agentCodePush?: AgentCodePushGrant | null;
  agentGithubPush?: AgentGithubPushGrant | null;
  updatedAt?: Date;
}
