-- ============================================================================
-- 0000_baseline_schema.sql — Complete Baseline Schema
-- ============================================================================
--
-- This file creates the full Synap data-pod schema from scratch.
-- Every statement is idempotent (IF NOT EXISTS / IF NOT EXISTS guards).
-- It is safe to run on an empty DB or on a fully-provisioned pod.
--
-- At the end of this file, every legacy migration filename is inserted
-- into _migrations so the runner skips them on existing pods.
-- ============================================================================

-- ─── Extensions ──────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- ─── Enums ───────────────────────────────────────────────────────────────────

DO $$ BEGIN
  CREATE TYPE "secret_type" AS ENUM (
    'password', 'api_key', 'credential', 'note', 'card',
    'identity', 'ssh_key', 'certificate', 'env_variable',
    'database', 'oauth'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END; $$;

-- ─── 1. users ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "users" (
  "id"                  text        PRIMARY KEY,
  "email"               text        NOT NULL UNIQUE,
  "name"                text,
  "email_verified"      boolean     NOT NULL DEFAULT false,
  "avatar_url"          text,
  "timezone"            text        NOT NULL DEFAULT 'UTC',
  "locale"              text        NOT NULL DEFAULT 'en',
  "user_type"           text        NOT NULL DEFAULT 'human',
  "agent_metadata"      jsonb,
  "kratos_identity_id"  text,
  "last_synced_at"      timestamp with time zone,
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified" boolean DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatar_url" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "timezone" text DEFAULT 'UTC';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "locale" text DEFAULT 'en';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "control_plane_user_id" text;
CREATE UNIQUE INDEX IF NOT EXISTS "users_control_plane_user_id_unique"
  ON "users" ("control_plane_user_id") WHERE "control_plane_user_id" IS NOT NULL;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "user_type" text DEFAULT 'human';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_metadata" jsonb;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "created_via" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "timezone_chosen_at" timestamp with time zone;
-- 0320: the computer an agent runs on (MACHINE-IDENTITY-PLAN). FK + the
-- (person, type, computer) unique index live in 0320.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "host_user_id" text;
-- 0395: the OS user an agent runs as on its computer, and its job (the
-- (person, type, computer, seat, role) unique index lives in 0395).
-- 0530: the role left that index: one agent per (person, type, computer,
-- seat), its index in 0530; `agent_role` is the agent's default role.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "host_seat" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_role" text;
-- 0329: agent pause (agent routing W1b).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_paused_at" timestamp with time zone;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_paused_by" text;
-- 0388: whose computer it is ('person' | 'agent' | 'shared'; NULL off computers).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "computer_belongs_to" text;
-- 0404: the agent's link to its installed agent template (by slug).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "agent_template_slug" text;
DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_computer_belongs_to_check"
    CHECK ("computer_belongs_to" IS NULL
      OR "computer_belongs_to" IN ('person', 'agent', 'shared'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kratos_identity_id" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_synced_at" timestamp with time zone;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

-- ─── 2. workspaces + workspace_members + invites ─────────────────────────────

CREATE TABLE IF NOT EXISTS "workspaces" (
  "id"                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "owner_id"            text        NOT NULL,
  "name"                text        NOT NULL,
  "description"         text,
  "type"                text        NOT NULL DEFAULT 'personal',
  "settings"            jsonb       NOT NULL DEFAULT '{}',
  "subscription_tier"   text,
  "subscription_status" text,
  "stripe_customer_id"  text,
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "owner_id" text;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "type" text DEFAULT 'personal';
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "settings" jsonb DEFAULT '{}';
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "subscription_tier" text;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "subscription_status" text;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "stripe_customer_id" text;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
-- workspace_type column promotion (mirrors 0042_workspace_type_column.sql)
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "workspace_type" text NOT NULL DEFAULT 'personal';
CREATE INDEX IF NOT EXISTS "idx_workspaces_workspace_type" ON "workspaces" ("workspace_type");
CREATE INDEX IF NOT EXISTS "idx_workspaces_owner_workspace_type" ON "workspaces" ("owner_id", "workspace_type");
-- Soft-archive support (mirrors 0020_workspaces_archived_at.sql)
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone;
-- Domain self-description (mirrors 0152_workspace_domain.sql)
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "domain" text;
-- Workspace identity (0308): no two ACTIVE spaces share a name, pod-wide.
-- Guarded: on a re-run baseline over a pod that still holds duplicates, the
-- index is left to 0308 (which dedupes first) instead of aborting boot.
-- The active-template twin (package_slug) is created by 0308 only — the
-- column itself arrives in 0039, not in this baseline.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "workspaces_active_name_unique"
    ON "workspaces" (lower(btrim("name")))
    WHERE "archived_at" IS NULL;
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'baseline: workspaces_active_name_unique deferred to 0308 (duplicate active names present)';
END $$;
CREATE INDEX IF NOT EXISTS "workspaces_active_idx"
  ON "workspaces" ("created_at" DESC)
  WHERE "archived_at" IS NULL;

CREATE TABLE IF NOT EXISTS "workspace_members" (
  "id"            uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id"       text  NOT NULL,
  "role"          text  NOT NULL,
  "joined_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "invited_by"    text
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "role" text;
ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "joined_at" timestamp with time zone DEFAULT now();
ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "invited_by" text;
-- One membership row per (workspace_id, user_id) — see migration 0164.
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_members_workspace_user_unique"
  ON "workspace_members" ("workspace_id", "user_id");

CREATE TABLE IF NOT EXISTS "invites" (
  "id"            uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "type"          text  NOT NULL,
  "workspace_id"  uuid  REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "email"         text  NOT NULL,
  "role"          text  NOT NULL,
  "token"         text  NOT NULL UNIQUE,
  "invited_by"    text  NOT NULL,
  "expires_at"    timestamp with time zone NOT NULL,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "type" text;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "email" text;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "role" text;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "token" text;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "invited_by" text;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
-- token_digest (migration 0353): the token's SHA-256 (hex), the one lookup
-- key (decision B2). Not written "-- 0353:": that prefix opens a NEW block at
-- the end of this file (the migrations-0339/0340 tests slice on it).
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "token_digest" text;
CREATE UNIQUE INDEX IF NOT EXISTS "invites_token_digest_key" ON "invites" ("token_digest");
-- earlier_token_digests (migration 0612): the earlier links that still open a
-- pending pod or space invite. Not written "-- 0612:" (see token_digest).
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "earlier_token_digests" text[];
-- project_id / resource_type / resource_id (migration 0529): a 'project'
-- invite seats a guest on one project and names the shared record. Its FK to
-- `projects` is added by 0529 itself (`projects` is created later, by 0151).
-- Not written "-- 0529:" (see token_digest).
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "project_id" uuid;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "resource_type" text;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "resource_id" uuid;
-- 0608: the team role an invite gives (NULL: its `role` alone).
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "team_role_id" uuid;
CREATE INDEX IF NOT EXISTS "invites_project_id_idx"
  ON "invites" ("project_id") WHERE "project_id" IS NOT NULL;

-- pod_members — durable pod-membership identity, the singleton-pod peer of
-- workspace_members (mirrors 0205_pod_members.sql). No pod_id: the pod is a
-- singleton deployment, so membership is keyed on user_id alone.
CREATE TABLE IF NOT EXISTS "pod_members" (
  "id"         uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    text  NOT NULL,
  "pod_role"   text  NOT NULL,
  "invited_by" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "user_id"    text;
ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "pod_role"   text;
ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "invited_by" text;
ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
-- removed_at (migration 0357): set by `removeFromPod`; a row is access only
-- while it is NULL (founder Q-B1). Not written "-- 0357:" (see token_digest).
ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "removed_at" timestamp with time zone;
-- One pod-membership row per user_id (the pod is a singleton — no pod_id).
CREATE UNIQUE INDEX IF NOT EXISTS "pod_members_user_unique"
  ON "pod_members" ("user_id");

-- invite_acceptances — the durable trace of an accepted invite (mirrors
-- 0334). The invites row is deleted on acceptance; this keeps who it let in.
CREATE TABLE IF NOT EXISTS "invite_acceptances" (
  "invite_id"         uuid PRIMARY KEY,
  "user_id"           text NOT NULL,
  "invite_type"       text NOT NULL,
  "invited_email"     text NOT NULL,
  "invited_by"        text NOT NULL,
  "invite_expires_at" timestamp with time zone NOT NULL,
  "accepted_at"       timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "invite_acceptances_user_idx"
  ON "invite_acceptances" ("user_id");

-- library_groups — the Library's persistent groups (mirrors 0328,
-- capture-vs-library decision, wave L2). Owner-floored; item membership lives on the item.
CREATE TABLE IF NOT EXISTS "library_groups" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"             text NOT NULL,
  "workspace_id"        uuid,
  "key"                 text NOT NULL,
  "name"                text NOT NULL,
  "note"                text,
  "origin"              text NOT NULL DEFAULT 'user',
  "outputs"             jsonb NOT NULL DEFAULT '[]'::jsonb,
  "container_entity_id" uuid,
  "building_at"         timestamptz,
  "built_at"            timestamptz,
  "build_proposal_ids"  jsonb NOT NULL DEFAULT '[]'::jsonb,
  "archived_at"         timestamptz,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  "updated_at"          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "library_groups_user_key_unique"
  ON "library_groups" ("user_id", "key");
CREATE INDEX IF NOT EXISTS "library_groups_user_live_idx"
  ON "library_groups" ("user_id", "updated_at") WHERE "archived_at" IS NULL;

-- device_auth_requests — the device door (mirrors 0321, MACHINE-IDENTITY-PLAN
-- W2). Hashes only: no code, token or key is ever stored in clear.
CREATE TABLE IF NOT EXISTS "device_auth_requests" (
  "id"                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "device_code_hash"      text NOT NULL,
  "user_code_hash"        text NOT NULL,
  "status"                text NOT NULL DEFAULT 'pending',
  "client_name"           text NOT NULL,
  "hostname"              text NOT NULL,
  "platform"              text,
  "requested_agents"      text[] NOT NULL DEFAULT '{}',
  "requester_ip"          text,
  "user_agent"            text,
  "approved_by_user_id"   text REFERENCES "users"("id") ON DELETE SET NULL,
  "approved_at"           timestamptz,
  "approved_agents"       text[],
  "machine_user_id"       text REFERENCES "users"("id") ON DELETE SET NULL,
  "machine_name"          text,
  "computer_belongs_to"   text,
  "agent_write_mode"      text,
  "seat"                  text,
  "seat_id"               text,
  "held"                  jsonb,
  "requested_rows"        jsonb,
  "agent_actions"         jsonb,
  "minted_key_id"         uuid,
  "failed_code_attempts"  integer NOT NULL DEFAULT 0,
  "poll_interval_seconds" integer NOT NULL DEFAULT 5,
  "last_polled_at"        timestamptz,
  "consumed_at"           timestamptz,
  "expires_at"            timestamptz NOT NULL,
  "created_at"            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "device_auth_requests_device_code_hash_idx"
  ON "device_auth_requests" ("device_code_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "device_auth_requests_pending_user_code_idx"
  ON "device_auth_requests" ("user_code_hash") WHERE "status" = 'pending';

-- key_requests — the CLI's door to a key (mirrors 0363, keys plan Decision 4).
-- Hashes only: no code, token or key is ever stored in clear.
CREATE TABLE IF NOT EXISTS "key_requests" (
  "id"                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "request_code_hash"          text NOT NULL,
  "status"                     text NOT NULL DEFAULT 'pending',
  "requester_user_id"          text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "requester_key_id"           uuid,
  "person_user_id"             text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "template_id"                text NOT NULL,
  "requested_name"             text NOT NULL,
  "requested_uses"             text[] NOT NULL DEFAULT '{}',
  "requested_permissions"      text[] NOT NULL DEFAULT '{}',
  "requested_workspace_ids"    uuid[],
  "requested_project_ids"      uuid[],
  "requested_entity_ids"       uuid[],
  "requested_expires_in_days"  integer,
  "requested_never_expires"    boolean NOT NULL DEFAULT false,
  "approved_by_user_id"        text REFERENCES "users"("id") ON DELETE SET NULL,
  "approved_at"                timestamptz,
  "approved_draft"             jsonb,
  "minted_key_id"              uuid,
  "poll_interval_seconds"      integer NOT NULL DEFAULT 5,
  "last_polled_at"             timestamptz,
  "consumed_at"                timestamptz,
  "expires_at"                 timestamptz NOT NULL,
  "created_at"                 timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "key_requests_request_code_hash_idx"
  ON "key_requests" ("request_code_hash");
CREATE INDEX IF NOT EXISTS "key_requests_requester_idx"
  ON "key_requests" ("requester_user_id");
CREATE INDEX IF NOT EXISTS "key_requests_person_idx"
  ON "key_requests" ("person_user_id");

-- mcp_connect_codes — one-time consent codes for the CP-MCP pod-accept gate
-- (mirrors 0206_mcp_connect_codes.sql). Only a sha256 HASH of the code is stored;
-- single-use (consumed_at) + short TTL (expires_at). The claude-web agent key is
-- minted at REDEEM time, so no plaintext key touches a browser-facing channel.
CREATE TABLE IF NOT EXISTS "mcp_connect_codes" (
  "code_hash"   text PRIMARY KEY,
  "pod_user_id" text NOT NULL,
  "scopes"      text[] NOT NULL DEFAULT '{}',
  "agent_type"  text NOT NULL,
  "created_at"  timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at"  timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "mcp_connect_codes" ADD COLUMN IF NOT EXISTS "pod_user_id" text;
ALTER TABLE "mcp_connect_codes" ADD COLUMN IF NOT EXISTS "scopes"      text[] DEFAULT '{}';
ALTER TABLE "mcp_connect_codes" ADD COLUMN IF NOT EXISTS "agent_type"  text;
ALTER TABLE "mcp_connect_codes" ADD COLUMN IF NOT EXISTS "created_at"  timestamp with time zone DEFAULT now();
ALTER TABLE "mcp_connect_codes" ADD COLUMN IF NOT EXISTS "expires_at"  timestamp with time zone;
ALTER TABLE "mcp_connect_codes" ADD COLUMN IF NOT EXISTS "consumed_at" timestamp with time zone;
CREATE INDEX IF NOT EXISTS "mcp_connect_codes_expires_at_idx"
  ON "mcp_connect_codes" ("expires_at");

-- oauth_clients / oauth_authorization_codes — the pod as its OWN OAuth 2.1
-- authorization server (mirrors 0207_pod_oauth_authorization_server.sql). This
-- is Path B: claude.ai talks straight to `<pod>/mcp` with the control plane out
-- of the trust path entirely. Clients are PUBLIC (no secret — PKCE S256 protects
-- the exchange); only sha256(code) is stored, single-use via consumed_at. The
-- access token is an `api_keys` row minted at /token, not a row here.
CREATE TABLE IF NOT EXISTS "oauth_clients" (
  "client_id"     text PRIMARY KEY,
  "client_name"   text NOT NULL,
  "redirect_uris" text[] NOT NULL DEFAULT '{}',
  "scopes"        text[] NOT NULL DEFAULT '{}',
  "created_at"    timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "client_name"   text;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "redirect_uris" text[] DEFAULT '{}';
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "scopes"        text[] DEFAULT '{}';
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "created_at"    timestamp with time zone DEFAULT now();
-- 0338 CIMD columns. No CHECK here: 0338 adds it on fresh databases too, since
-- it runs after this file.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "client_kind" text NOT NULL DEFAULT 'dcr';
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "client_uri" text;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "initiate_login_uri" text;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "requested_permissions" text[] NOT NULL DEFAULT '{}';
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "metadata_fetched_at" timestamp with time zone;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "metadata_expires_at" timestamp with time zone;
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "metadata_sha256" text;
-- 0338b: the workspace templates a pod app declares (`synap_templates`).
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "requested_templates" text[] NOT NULL DEFAULT '{}';
-- 0339b: why the document asks for each permission (`synap_requests[].reason`).
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "requested_reasons" jsonb NOT NULL DEFAULT '{}'::jsonb;
-- 0379: the permissions it asks for pod-wide (`synap_requests[].scope = "pod"`).
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "requested_pod_wide" text[] NOT NULL DEFAULT '{}';
-- 0437: the entries that list their kinds (`synap_requests[].kinds`), as declared.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "requested_kind_groups" jsonb NOT NULL DEFAULT '[]'::jsonb;
-- 0582: the writes it asks for at the pod place (`synap_requests[].podPlace`).
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "requested_pod_place" text[] NOT NULL DEFAULT '{}';
-- 0614: the picture it declares (`logo_uri`), read by the pod, inline.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "logo" text;

CREATE TABLE IF NOT EXISTS "oauth_authorization_codes" (
  "code_hash"      text PRIMARY KEY,
  "client_id"      text NOT NULL,
  "user_id"        text NOT NULL,
  "redirect_uri"   text NOT NULL,
  "scopes"         text[] NOT NULL DEFAULT '{}',
  "code_challenge" text NOT NULL,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at"     timestamp with time zone NOT NULL,
  "consumed_at"    timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "client_id"      text;
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "user_id"        text;
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "redirect_uri"   text;
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "scopes"         text[] DEFAULT '{}';
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "code_challenge" text;
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "created_at"     timestamp with time zone DEFAULT now();
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "expires_at"     timestamp with time zone;
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "consumed_at"    timestamp with time zone;
-- 0338: the RFC 8707 resource the code was issued for.
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "resource" text;
-- 0338b: the approved app a pod app's code redeems to. No foreign key here
-- (apps is created further down): 0338b adds it on fresh databases too.
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "app_id" uuid;
-- 0339: the app grant a person consented to (app clients only).
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "app_grant" jsonb;
-- 0340: the consenting session's real `authenticated_at`, which a Synap
-- app's device takes as its step-up clock.
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "auth_time" timestamp with time zone;
-- 0340: a Synap app's step-up code re-confirms a device, never makes one.
ALTER TABLE "oauth_authorization_codes" ADD COLUMN IF NOT EXISTS "step_up" boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "oauth_authorization_codes_expires_at_idx"
  ON "oauth_authorization_codes" ("expires_at");

-- ─── 3. events ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "events" (
  "id"             uuid      NOT NULL DEFAULT gen_random_uuid(),
  "timestamp"      timestamp with time zone NOT NULL DEFAULT now(),
  "type"           text      NOT NULL,
  "subject_id"     text      NOT NULL,
  "subject_type"   text      NOT NULL,
  "data"           jsonb     NOT NULL,
  "metadata"       jsonb,
  "source"         text      DEFAULT 'api',
  "correlation_id" uuid,
  "user_id"        text      NOT NULL,
  -- Agent-run observability telemetry (0131). All nullable, no defaults.
  "is_agent"       boolean,
  "agent_user_id"  text,
  "agent_type"     text,
  "model"          text,
  "provider"       text,
  "cost_usd"       numeric(12,6),
  "tokens_in"      integer,
  "tokens_out"     integer,
  "tokens_total"   integer,
  "latency_ms"     integer,
  "tool_count"     integer,
  "run_status"     text,
  "finish_reason"  text,
  -- Workspace context as a first-class column (0223). Nullable, no default.
  "workspace_id"   text,
  -- Governance linkage (0231): the proposal an AGENT write went through
  -- (auto-approved OR pending→approved). NULL = the write executed with no
  -- proposal. No FK — events are immutable history, proposals are deletable.
  "proposal_id"    uuid,
  -- Temporal spine (0241): the focus session that produced this event — the
  -- only handle on the spine that carries an INTENT (the session's goal).
  -- NULL = the write happened outside any session. No FK, same reason as above.
  "session_id"     uuid,
  -- App attribution (0310): the application (`app_<uuid>` public_id) whose key
  -- produced this write, next to `user_id` (the connecting human). NULL = bare
  -- / human write. No FK — the app row is revocable, events are immutable.
  "app_id"         text,
  -- Daily-ceiling bookkeeping exemption (0365): TRUE = an agent's bookkeeping
  -- of its OWN focus session, skipped by the daily write count. NULL = counted.
  "ceiling_exempt" boolean,
  PRIMARY KEY ("id", "timestamp")
);
-- NOTE on ALTER for "events": it is a TimescaleDB hypertable with columnstore
-- compression. ADD COLUMN with a *non-constant* default is unsupported on a
-- compressed hypertable — but the observability columns below are all nullable
-- with NO default, which IS supported, so the catch-up ALTERs are safe on an
-- existing hypertable. (Catch-up DDL kept identical to 0131_agent_run_observability.sql.)
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "is_agent"      boolean;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "agent_user_id" text;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "agent_type"    text;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "model"         text;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "provider"      text;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "cost_usd"      numeric(12,6);
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "tokens_in"     integer;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "tokens_out"    integer;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "tokens_total"  integer;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "latency_ms"    integer;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "tool_count"    integer;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "run_status"    text;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "finish_reason" text;
-- Workspace context as a first-class column (0223).
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "workspace_id"  text;
-- Governance linkage as a first-class column (0231).
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "proposal_id"   uuid;
-- Temporal spine as a first-class column (0241).
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "session_id"    uuid;
-- App attribution as a first-class column (0310). Nullable, no default —
-- supported on a compressed hypertable (same reasoning as the ALTERs above).
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "app_id"        text;
-- Daily-ceiling bookkeeping exemption (0365). Nullable, no default.
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "ceiling_exempt" boolean;

CREATE INDEX IF NOT EXISTS "idx_events_subject"
  ON "events" ("subject_type", "subject_id", "timestamp");

CREATE INDEX IF NOT EXISTS "idx_events_user_type"
  ON "events" ("user_id", "type");

CREATE INDEX IF NOT EXISTS "idx_events_timestamp"
  ON "events" ("timestamp");

-- Reactions projection: correlation-id fan-out lookup (migration 0033).
CREATE INDEX IF NOT EXISTS "idx_events_correlation_id"
  ON "events" ("correlation_id")
  WHERE "correlation_id" IS NOT NULL;

-- Agent-run observability: "all runs by this agent" lookup (migration 0131).
CREATE INDEX IF NOT EXISTS "events_agent_user_id_idx"
  ON "events" ("agent_user_id")
  WHERE "agent_user_id" IS NOT NULL;

-- Workspace-scoped event lookup (migration 0223). Partial so only
-- workspace-scoped rows are indexed.
CREATE INDEX IF NOT EXISTS "idx_events_workspace_id"
  ON "events" ("workspace_id")
  WHERE "workspace_id" IS NOT NULL;

-- Ungoverned-AI-write blind spot (migration 0231): "agent writes that never
-- went through a proposal". Partial so only un-stamped agent rows are indexed.
CREATE INDEX IF NOT EXISTS "idx_events_ungoverned_agent"
  ON "events" ("agent_user_id", "timestamp")
  WHERE "is_agent" = true AND "proposal_id" IS NULL;

-- "Everything that happened in this session, in order" (migration 0241).
-- Partial so only session-attributed rows are indexed.
CREATE INDEX IF NOT EXISTS "idx_events_session_id"
  ON "events" ("session_id", "timestamp")
  WHERE "session_id" IS NOT NULL;

-- "What has this app done?" (migration 0311). `app_id` was added by 0310 for
-- attribution; this is the index its first READER needs. Partial so only
-- app-attributed rows are indexed (0310 leaves it NULL for every human write).
CREATE INDEX IF NOT EXISTS "idx_events_app_id"
  ON "events" ("app_id", "timestamp")
  WHERE "app_id" IS NOT NULL;

-- Dev-loop facts read by type over a time range (migration 0474): PR facts,
-- CI runs, deploys, repo snapshots, a session's devbox jobs.
CREATE INDEX IF NOT EXISTS "idx_events_type_timestamp"
  ON "events" ("type", "timestamp");

-- The dev facts by the keys the PR-state read matches (migration 0522): a
-- PR's facts, its CI runs (by PR, by head sha) and its merge's deploys.
CREATE INDEX IF NOT EXISTS "idx_events_dev_pr_key"
  ON "events" ((lower("data"->>'repo') || '#' || ("data"->>'number')), "timestamp")
  WHERE ("data"->>'number') IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_events_dev_run_pr_key"
  ON "events" ((lower("data"->>'repo') || '#' || ("data"->>'pr')), "timestamp")
  WHERE ("data"->>'pr') IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_events_dev_sha7"
  ON "events" ((lower(left("data"->>'sha', 7))), "timestamp")
  WHERE ("data"->>'sha') IS NOT NULL;

-- ─── 4. profiles + profile_workspace_access ──────────────────────────────────

CREATE TABLE IF NOT EXISTS "profiles" (
  "id"               uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"             text    NOT NULL,
  "display_name"     text    NOT NULL,
  "parent_profile_id" uuid,
  "ui_hints"         jsonb   NOT NULL DEFAULT '{}',
  "default_values"   jsonb   NOT NULL DEFAULT '{}',
  "semantic_slug"    text,
  "scope"            text    NOT NULL DEFAULT 'workspace',
  "user_id"          text,
  "workspace_id"     uuid    REFERENCES "workspaces"("id") ON DELETE CASCADE,
  -- DEFAULT 'pod' since 0220 — kinds are pod-wide (APP-DOCK-MENTAL-MODEL-PLAN
  -- §1b). The "role => workspace" half is enforced at the write door
  -- (resolveEntityScope in profile-repository.ts); a column default cannot read
  -- a sibling column.
  "entity_scope"     text    NOT NULL DEFAULT 'pod',
  -- Role-category grouping key (0222): a role-profile tagged with a category
  -- joins that category's cohort for `entity.query`'s `roleCategory` selector.
  "role_category"    text,
  -- Provenance + lifecycle (0263): who brought the kind into the pod, and its
  -- vetting state (separate from the is_active tombstone). CHECKs live in 0263.
  "origin"           text    NOT NULL DEFAULT 'unknown',
  "lifecycle"        text    NOT NULL DEFAULT 'active',
  "owner_kind"       text,
  "owner_id"         text,
  "is_active"        boolean NOT NULL DEFAULT true,
  "version"          integer NOT NULL DEFAULT 1,
  "created_at"       timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"       timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "slug" text;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "display_name" text;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "parent_profile_id" uuid;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "ui_hints" jsonb DEFAULT '{}';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "default_values" jsonb DEFAULT '{}';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "semantic_slug" text;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT 'workspace';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "entity_scope" text DEFAULT 'pod';
-- Idempotent for pre-existing tables where the column already carried the old
-- 'workspace' default (0060). ADD COLUMN IF NOT EXISTS is a no-op there, so the
-- default must be set separately. Existing ROWS are never touched — see 0220.
ALTER TABLE "profiles" ALTER COLUMN "entity_scope" SET DEFAULT 'pod';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "default_dashboard_renderer" jsonb;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "default_list_renderer"   jsonb;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "default_detail_renderer" jsonb;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "origin" text NOT NULL DEFAULT 'unknown';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "lifecycle" text NOT NULL DEFAULT 'active';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "owner_kind" text;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "owner_id" text;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "default_renderers" jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Kind + Facets (0174): 'kind' = primary type, 'role' = attachable facet.
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "profile_kind" text NOT NULL DEFAULT 'kind';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "applicable_kinds" text[];
-- AI teaching substrate (mig 0183).
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "ai_posture" jsonb;
-- Query-understanding vocabulary (mig 0197).
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "plural" text;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "synonyms" text[];
-- Role-category grouping key (mig 0222).
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "role_category" text;

-- Self-reference FK for parent_profile_id
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'profiles' AND constraint_name = 'profiles_parent_profile_id_fkey'
  ) THEN
    ALTER TABLE "profiles"
      ADD CONSTRAINT "profiles_parent_profile_id_fkey"
      FOREIGN KEY ("parent_profile_id") REFERENCES "profiles"("id") ON DELETE SET NULL;
  END IF;
END; $$;

CREATE INDEX IF NOT EXISTS "profiles_parent_profile_id_idx"
  ON "profiles" ("parent_profile_id");

CREATE INDEX IF NOT EXISTS "profiles_scope_idx"
  ON "profiles" ("scope", "workspace_id", "user_id");

-- Role-category cohort lookup (0222) — partial, most profiles carry no category.
CREATE INDEX IF NOT EXISTS "profiles_role_category_idx"
  ON "profiles" ("role_category")
  WHERE "role_category" IS NOT NULL;

-- Partial unique indexes for slug scoping (migration 0052)
CREATE UNIQUE INDEX IF NOT EXISTS "profiles_slug_system_shared_uniq"
  ON "profiles" ("slug")
  WHERE "scope" IN ('system', 'shared');

CREATE UNIQUE INDEX IF NOT EXISTS "profiles_slug_workspace_uniq"
  ON "profiles" ("slug", "workspace_id")
  WHERE "scope" = 'workspace';

CREATE UNIQUE INDEX IF NOT EXISTS "profiles_slug_user_uniq"
  ON "profiles" ("slug", "user_id")
  WHERE "scope" = 'user';

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_profile_kind_check'
  ) THEN
    ALTER TABLE "profiles"
      ADD CONSTRAINT "profiles_profile_kind_check"
      CHECK ("profile_kind" IN ('kind', 'role'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "profile_workspace_access" (
  "profile_id"    uuid NOT NULL REFERENCES "profiles"("id") ON DELETE CASCADE,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "granted_at"    timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("profile_id", "workspace_id")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "profile_workspace_access" ADD COLUMN IF NOT EXISTS "profile_id" uuid REFERENCES "profiles"("id") ON DELETE CASCADE;
ALTER TABLE "profile_workspace_access" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "profile_workspace_access" ADD COLUMN IF NOT EXISTS "granted_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "profile_workspace_access_workspace_idx"
  ON "profile_workspace_access" ("workspace_id");

-- space_access (0448): an object homed in one space shared with another; it
-- takes over from profile_workspace_access (0448 copies, mirrors and adds the
-- delete triggers).
CREATE TABLE IF NOT EXISTS "space_access" (
  "object_type"  text NOT NULL,
  "object_id"    uuid NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "granted_by"   text,
  "granted_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "space_access_pkey" PRIMARY KEY ("object_type", "object_id", "workspace_id")
);

CREATE INDEX IF NOT EXISTS "space_access_workspace_idx"
  ON "space_access" ("workspace_id");

-- ─── 5. relation_defs ────────────────────────────────────────────────────────
-- Must come before property_defs (which references it)

CREATE TABLE IF NOT EXISTS "relation_defs" (
  "id"              uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"            text    NOT NULL,
  "display_name"    text    NOT NULL,
  "description"     text,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id"         text    NOT NULL,
  "ui_hints"        jsonb   NOT NULL DEFAULT '{}',
  "is_directional"  boolean NOT NULL DEFAULT true,
  "created_at"      timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"      timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "relation_defs_slug_workspace_unique" UNIQUE ("slug", "workspace_id")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "slug" text;
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "display_name" text;
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "ui_hints" jsonb DEFAULT '{}';
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "is_directional" boolean DEFAULT true;
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "relation_defs" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "relation_defs_workspace_id_idx"
  ON "relation_defs" ("workspace_id");

-- ─── 6. property_defs ────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "property_defs" (
  "id"                uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"              text  NOT NULL,
  "profile_id"        uuid  REFERENCES "profiles"("id") ON DELETE CASCADE,
  "workspace_id"      uuid  REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "value_type"        text  NOT NULL,
  "constraints"       jsonb NOT NULL DEFAULT '{}',
  "ui_hints"          jsonb NOT NULL DEFAULT '{}',
  "relation_def_id"   uuid  REFERENCES "relation_defs"("id") ON DELETE SET NULL,
  "target_profile_id" uuid  REFERENCES "profiles"("id") ON DELETE SET NULL,
  "target_profile_ids" uuid[],
  "created_at"        timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"        timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "slug" text;
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "profile_id" uuid REFERENCES "profiles"("id") ON DELETE CASCADE;
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "value_type" text;
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "constraints" jsonb DEFAULT '{}';
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "ui_hints" jsonb DEFAULT '{}';
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "relation_def_id" uuid REFERENCES "relation_defs"("id") ON DELETE SET NULL;
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "target_profile_id" uuid REFERENCES "profiles"("id") ON DELETE SET NULL;
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "target_profile_ids" uuid[];
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "property_defs_value_type_idx"
  ON "property_defs" ("value_type");

CREATE INDEX IF NOT EXISTS "property_defs_profile_id_idx"
  ON "property_defs" ("profile_id");

CREATE INDEX IF NOT EXISTS "property_defs_relation_def_id_idx"
  ON "property_defs" ("relation_def_id")
  WHERE "relation_def_id" IS NOT NULL;

-- Partial unique indexes for property_defs scoping (migration 0065)
CREATE UNIQUE INDEX IF NOT EXISTS "property_defs_global_slug_uniq"
  ON "property_defs" ("slug")
  WHERE "profile_id" IS NULL AND "workspace_id" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "property_defs_profile_base_slug_uniq"
  ON "property_defs" ("slug", "profile_id")
  WHERE "workspace_id" IS NULL AND "profile_id" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "property_defs_workspace_overlay_slug_uniq"
  ON "property_defs" ("slug", "profile_id", "workspace_id")
  WHERE "workspace_id" IS NOT NULL AND "profile_id" IS NOT NULL;

-- ─── 7. profile_properties ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "profile_properties" (
  "profile_id"      uuid    NOT NULL REFERENCES "profiles"("id") ON DELETE CASCADE,
  "property_def_id" uuid    NOT NULL REFERENCES "property_defs"("id") ON DELETE CASCADE,
  "required"        boolean NOT NULL DEFAULT false,
  "default_value"   jsonb,
  "display_order"   integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("profile_id", "property_def_id")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "profile_id" uuid REFERENCES "profiles"("id") ON DELETE CASCADE;
ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "property_def_id" uuid REFERENCES "property_defs"("id") ON DELETE CASCADE;
ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "required" boolean DEFAULT false;
ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "default_value" jsonb;
ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "display_order" integer DEFAULT 0;

CREATE INDEX IF NOT EXISTS "profile_properties_profile_id_idx"
  ON "profile_properties" ("profile_id");

CREATE INDEX IF NOT EXISTS "profile_properties_property_def_id_idx"
  ON "profile_properties" ("property_def_id");

-- ─── 8. profile_relations ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "profile_relations" (
  "source_profile_id" uuid    NOT NULL REFERENCES "profiles"("id") ON DELETE CASCADE,
  "target_profile_id" uuid    NOT NULL REFERENCES "profiles"("id") ON DELETE CASCADE,
  "relation_def_id"   uuid    NOT NULL REFERENCES "relation_defs"("id") ON DELETE CASCADE,
  "display_order"     integer NOT NULL DEFAULT 0,
  "property_def_id"   uuid    REFERENCES "property_defs"("id") ON DELETE SET NULL,
  "metadata"          jsonb   NOT NULL DEFAULT '{}',
  PRIMARY KEY ("source_profile_id", "target_profile_id", "relation_def_id")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "profile_relations" ADD COLUMN IF NOT EXISTS "source_profile_id" uuid REFERENCES "profiles"("id") ON DELETE CASCADE;
ALTER TABLE "profile_relations" ADD COLUMN IF NOT EXISTS "target_profile_id" uuid REFERENCES "profiles"("id") ON DELETE CASCADE;
ALTER TABLE "profile_relations" ADD COLUMN IF NOT EXISTS "relation_def_id" uuid REFERENCES "relation_defs"("id") ON DELETE CASCADE;
ALTER TABLE "profile_relations" ADD COLUMN IF NOT EXISTS "display_order" integer DEFAULT 0;
ALTER TABLE "profile_relations" ADD COLUMN IF NOT EXISTS "property_def_id" uuid REFERENCES "property_defs"("id") ON DELETE SET NULL;
ALTER TABLE "profile_relations" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';

CREATE INDEX IF NOT EXISTS "profile_relations_source_profile_id_idx"
  ON "profile_relations" ("source_profile_id");

CREATE INDEX IF NOT EXISTS "profile_relations_target_profile_id_idx"
  ON "profile_relations" ("target_profile_id");

CREATE INDEX IF NOT EXISTS "profile_relations_relation_def_id_idx"
  ON "profile_relations" ("relation_def_id");

-- ─── 9. documents (created before entities because entities refs documents) ──

CREATE TABLE IF NOT EXISTS "documents" (
  "id"                       uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"                  text    NOT NULL,
  "workspace_id"             uuid    NOT NULL,
  "title"                    text    NOT NULL,
  "type"                     text    NOT NULL,
  "language"                 text,
  "storage_url"              text,
  "storage_key"              text,
  "size"                     integer NOT NULL DEFAULT 0,
  "mime_type"                text,
  "current_version"          integer NOT NULL DEFAULT 1,
  "last_saved_version"       integer NOT NULL DEFAULT 0,
  "working_state"            text,
  "working_state_updated_at" timestamp with time zone,
  "content_revision"         integer NOT NULL DEFAULT 1,
  "working_state_revision"   integer,
  "metadata"                 jsonb,
  "structure"                jsonb,
  "scope"                    jsonb,
  "refresh_automation_id"    uuid,
  "released_version_id"      uuid,
  "created_at"               timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"               timestamp with time zone NOT NULL DEFAULT now(),
  "deleted_at"               timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "type" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "language" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "storage_url" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "storage_key" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "size" integer DEFAULT 0;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "mime_type" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "current_version" integer DEFAULT 1;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "last_saved_version" integer DEFAULT 0;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "working_state" text;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "working_state_updated_at" timestamp with time zone;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "content_revision" integer NOT NULL DEFAULT 1;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "working_state_revision" integer;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "metadata" jsonb;
-- 0600: what a person edits when the body is its printed result (a deck).
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "structure" jsonb;
-- 0387: the living document's LensScope and its bound refresher (D4).
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "scope" jsonb;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "refresh_automation_id" uuid;
-- 0533: the current release, a document_versions ROW id (no FK: see 0533 §2).
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "released_version_id" uuid;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "documents_user_id_idx" ON "documents" ("user_id");
CREATE INDEX IF NOT EXISTS "documents_type_idx"    ON "documents" ("type");
-- One row per presigned-upload object (0300) — closes the concurrent-finalize race.
CREATE UNIQUE INDEX IF NOT EXISTS "documents_upload_storage_key_unique"
  ON "documents" ("storage_key")
  WHERE "storage_key" LIKE 'files/%/uploads/%';
-- The Library read index (mirrors 0328).
CREATE INDEX IF NOT EXISTS "documents_library_items_idx"
  ON "documents" ("user_id", "created_at" DESC, "id")
  WHERE "deleted_at" IS NULL AND "metadata" ? 'importItem';
-- The one door for outside media's bytes ledger (mirrors 0483).
CREATE INDEX IF NOT EXISTS "documents_user_held_media_sha256_idx"
  ON "documents" ("user_id", (("metadata" #>> '{heldMedia,sha256}')))
  WHERE "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS "document_versions" (
  "id"          uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "document_id" uuid    NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
  "version"     integer NOT NULL,
  "content"     text    NOT NULL,
  "author"      text    NOT NULL,
  "author_id"   text    NOT NULL,
  "message"     text,
  "structure"   jsonb,
  "kind"           text,
  "release_number" integer,
  "label"          text,
  "released_by"    text,
  "released_at"    timestamp with time zone,
  "created_at"  timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "document_id" uuid REFERENCES "documents"("id") ON DELETE CASCADE;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "version" integer;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "content" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "author" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "author_id" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "message" text;
-- 0600: the deck that stood with this body.
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "structure" jsonb;
-- 0533: the release fields (NULL kind = a draft; guards live in 0533).
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "kind" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "release_number" integer;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "label" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "released_by" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "released_at" timestamp with time zone;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "document_versions_document_id_idx"
  ON "document_versions" ("document_id");

CREATE INDEX IF NOT EXISTS "document_versions_version_idx"
  ON "document_versions" ("document_id", "version");

CREATE TABLE IF NOT EXISTS "document_sessions" (
  "id"                   uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "document_id"          uuid    NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
  "user_id"              text    NOT NULL,
  "channel_id"           uuid    NOT NULL,
  "is_active"            boolean NOT NULL DEFAULT true,
  "active_collaborators" jsonb,
  "started_at"           timestamp with time zone NOT NULL DEFAULT now(),
  "ended_at"             timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "document_sessions" ADD COLUMN IF NOT EXISTS "document_id" uuid REFERENCES "documents"("id") ON DELETE CASCADE;
ALTER TABLE "document_sessions" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "document_sessions" ADD COLUMN IF NOT EXISTS "channel_id" uuid;
ALTER TABLE "document_sessions" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true;
ALTER TABLE "document_sessions" ADD COLUMN IF NOT EXISTS "active_collaborators" jsonb;
ALTER TABLE "document_sessions" ADD COLUMN IF NOT EXISTS "started_at" timestamp with time zone DEFAULT now();
ALTER TABLE "document_sessions" ADD COLUMN IF NOT EXISTS "ended_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "document_sessions_document_id_idx"
  ON "document_sessions" ("document_id");

CREATE INDEX IF NOT EXISTS "document_sessions_user_id_idx"
  ON "document_sessions" ("user_id");

CREATE INDEX IF NOT EXISTS "document_sessions_active_idx"
  ON "document_sessions" ("is_active");

-- ─── 10. entities ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "entities" (
  "id"           uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"      text    NOT NULL,
  "workspace_id" uuid,
  "profile_id"   uuid    REFERENCES "profiles"("id") ON DELETE SET NULL,
  "type"         text    NOT NULL,
  "title"        text,
  "preview"      text,
  "document_id"  uuid    REFERENCES "documents"("id") ON DELETE SET NULL,
  "properties"   jsonb   NOT NULL DEFAULT '{}',
  "system_data"  jsonb   NOT NULL DEFAULT '{}',
  "version"      integer NOT NULL DEFAULT 1,
  "created_at"   timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"   timestamp with time zone NOT NULL DEFAULT now(),
  "deleted_at"   timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "profile_id" uuid REFERENCES "profiles"("id") ON DELETE SET NULL;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "type" text;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "preview" text;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "properties" jsonb DEFAULT '{}';
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "system_data" jsonb DEFAULT '{}';
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "entities_workspace_id_idx"
  ON "entities" ("workspace_id");

CREATE INDEX IF NOT EXISTS "entities_user_id_idx"
  ON "entities" ("user_id");

CREATE INDEX IF NOT EXISTS "entities_workspace_user_deleted_idx"
  ON "entities" ("workspace_id", "user_id", "deleted_at");

CREATE INDEX IF NOT EXISTS "entities_profile_id_idx"
  ON "entities" ("profile_id");

CREATE INDEX IF NOT EXISTS "entities_type_workspace_idx"
  ON "entities" ("type", "workspace_id");

-- 0523: at most one live next item per repeating item (recurring items).
CREATE UNIQUE INDEX IF NOT EXISTS "entities_repeat_previous_uq"
  ON "entities" (("system_data" #>> '{repeat,previousId}'))
  WHERE "deleted_at" IS NULL AND ("system_data" #>> '{repeat,previousId}') IS NOT NULL;

-- 0527: a series' items, for the past-due count (at most 2 open per series).
CREATE INDEX IF NOT EXISTS "entities_repeat_series_idx"
  ON "entities" (("system_data" #>> '{repeat,seriesId}'))
  WHERE "deleted_at" IS NULL AND ("system_data" #>> '{repeat,seriesId}') IS NOT NULL;

CREATE INDEX IF NOT EXISTS "entities_document_id_idx"
  ON "entities" ("document_id")
  WHERE "document_id" IS NOT NULL;

-- ─── 11. entity_property_index ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "entity_property_index" (
  "entity_id"       uuid    NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "property_def_id" uuid    NOT NULL REFERENCES "property_defs"("id") ON DELETE CASCADE,
  "value_text"      text,
  "value_num"       numeric,
  "value_bool"      boolean,
  "value_ts"        timestamp with time zone,
  "value_entity_id" uuid,
  "value_jsonb"     jsonb,
  PRIMARY KEY ("entity_id", "property_def_id")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "property_def_id" uuid REFERENCES "property_defs"("id") ON DELETE CASCADE;
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_text" text;
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_num" numeric;
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_bool" boolean;
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_ts" timestamp with time zone;
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_entity_id" uuid;
ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_jsonb" jsonb;

CREATE INDEX IF NOT EXISTS "entity_property_index_property_value_text_idx"
  ON "entity_property_index" ("property_def_id", "value_text");

CREATE INDEX IF NOT EXISTS "entity_property_index_property_value_num_idx"
  ON "entity_property_index" ("property_def_id", "value_num");

CREATE INDEX IF NOT EXISTS "entity_property_index_property_value_bool_idx"
  ON "entity_property_index" ("property_def_id", "value_bool");

CREATE INDEX IF NOT EXISTS "entity_property_index_property_value_ts_idx"
  ON "entity_property_index" ("property_def_id", "value_ts");

CREATE INDEX IF NOT EXISTS "entity_property_index_property_value_entity_idx"
  ON "entity_property_index" ("property_def_id", "value_entity_id");

CREATE INDEX IF NOT EXISTS "entity_property_index_entity_id_idx"
  ON "entity_property_index" ("entity_id");

-- ─── 12. entity_vectors ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "entity_vectors" (
  "entity_id"       uuid  PRIMARY KEY REFERENCES "entities"("id") ON DELETE CASCADE,
  "user_id"         text  NOT NULL,
  "embedding"       vector(1536),
  "embedding_model" text  NOT NULL DEFAULT 'text-embedding-3-small',
  "entity_type"     text  NOT NULL,
  "title"           text,
  "preview"         text,
  "file_url"        text,
  "indexed_at"      timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"      timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "embedding" vector(1536);
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "embedding_model" text DEFAULT 'text-embedding-3-small';
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "entity_type" text;
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "preview" text;
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "file_url" text;
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "indexed_at" timestamp with time zone DEFAULT now();
ALTER TABLE "entity_vectors" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "entity_vectors_user_id_idx"
  ON "entity_vectors" ("user_id");

-- HNSW index for cosine ANN search (pgvector)
CREATE INDEX IF NOT EXISTS "entity_vectors_embedding_hnsw_idx"
  ON "entity_vectors" USING hnsw ("embedding" vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- ─── 13. entity_external_links ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "entity_external_links" (
  "id"                    uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "entity_id"             uuid  NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "provider"              text  NOT NULL,
  "external_id"           text  NOT NULL,
  "nango_connection_id"   text  NOT NULL,
  "status"                text  NOT NULL DEFAULT 'active',
  "sync_hash"             text,
  "url"                   text,
  "last_synced_at"        timestamp with time zone NOT NULL DEFAULT now(),
  "disconnected_at"       timestamp with time zone,
  "created_at"            timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "provider" text;
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "nango_connection_id" text;
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active';
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "sync_hash" text;
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "url" text;  -- 0259
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "last_synced_at" timestamp with time zone DEFAULT now();
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "disconnected_at" timestamp with time zone;
ALTER TABLE "entity_external_links" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

-- 0261: one link per external record PER CONNECTION. NULL connection ids become
-- the `direct-import` sentinel so the unique key can never be bypassed by NULLs.
UPDATE "entity_external_links"
   SET "nango_connection_id" = 'direct-import'
 WHERE "nango_connection_id" IS NULL;
ALTER TABLE "entity_external_links" ALTER COLUMN "nango_connection_id" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "entity_external_links_provider_external_id_connection_idx"
  ON "entity_external_links" ("provider", "external_id", "nango_connection_id");
DROP INDEX IF EXISTS "entity_external_links_provider_external_id_idx";

CREATE INDEX IF NOT EXISTS "entity_external_links_entity_id_idx"
  ON "entity_external_links" ("entity_id");

CREATE INDEX IF NOT EXISTS "entity_external_links_provider_idx"
  ON "entity_external_links" ("provider");

CREATE INDEX IF NOT EXISTS "entity_external_links_nango_connection_id_idx"
  ON "entity_external_links" ("nango_connection_id");

CREATE INDEX IF NOT EXISTS "entity_external_links_status_idx"
  ON "entity_external_links" ("status");

-- ─── 14. entity_identity_signals ─────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "entity_identity_signals" (
  "id"           uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "entity_id"    uuid  NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "signal_type"  text  NOT NULL,
  "signal_value" text  NOT NULL,
  "source"       text  NOT NULL,
  "created_at"   timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_identity_signals" ADD COLUMN IF NOT EXISTS "entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "entity_identity_signals" ADD COLUMN IF NOT EXISTS "signal_type" text;
ALTER TABLE "entity_identity_signals" ADD COLUMN IF NOT EXISTS "signal_value" text;
ALTER TABLE "entity_identity_signals" ADD COLUMN IF NOT EXISTS "source" text;
ALTER TABLE "entity_identity_signals" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS "entity_identity_signals_type_value_entity_idx"
  ON "entity_identity_signals" ("signal_type", "signal_value", "entity_id");

CREATE INDEX IF NOT EXISTS "entity_identity_signals_entity_id_idx"
  ON "entity_identity_signals" ("entity_id");

CREATE INDEX IF NOT EXISTS "entity_identity_signals_signal_type_idx"
  ON "entity_identity_signals" ("signal_type");

-- ─── 15. entity_templates ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "entity_templates" (
  "id"               uuid    PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name"             text    NOT NULL,
  "description"      text,
  "user_id"          text,
  "workspace_id"     uuid    REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "target_type"      text    NOT NULL,
  "entity_type"      text,
  "inbox_item_type"  text,
  "config"           jsonb   NOT NULL DEFAULT '{}',
  "schema"           jsonb,
  "is_default"       boolean NOT NULL DEFAULT false,
  "is_public"        boolean NOT NULL DEFAULT false,
  "version"          integer NOT NULL DEFAULT 1,
  "created_at"       timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"       timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "valid_scope" CHECK (
    (user_id IS NOT NULL AND workspace_id IS NULL) OR
    (user_id IS NULL AND workspace_id IS NOT NULL)
  ),
  CONSTRAINT "target_type_check" CHECK (
    target_type IN ('entity', 'document', 'project', 'inbox_item')
  ),
  CONSTRAINT "unique_default_per_scope" UNIQUE (
    "user_id", "workspace_id", "target_type", "entity_type", "inbox_item_type", "is_default"
  )
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "target_type" text;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "entity_type" text;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "inbox_item_type" text;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "config" jsonb DEFAULT '{}';
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "schema" jsonb;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "is_default" boolean DEFAULT false;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "is_public" boolean DEFAULT false;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1;
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "entity_templates" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_templates_user"
  ON "entity_templates" ("user_id");

CREATE INDEX IF NOT EXISTS "idx_templates_workspace"
  ON "entity_templates" ("workspace_id");

CREATE INDEX IF NOT EXISTS "idx_templates_target_type"
  ON "entity_templates" ("target_type");

CREATE INDEX IF NOT EXISTS "idx_templates_entity_type"
  ON "entity_templates" ("entity_type");

CREATE INDEX IF NOT EXISTS "idx_templates_inbox_type"
  ON "entity_templates" ("inbox_item_type");

-- ─── 16. relations ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "relations" (
  "id"               uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"          text  NOT NULL,
  "workspace_id"     uuid  NOT NULL,
  "source_entity_id" uuid  NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "target_entity_id" uuid  NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "type"             text  NOT NULL,
  "metadata"         jsonb DEFAULT '{}',
  "created_at"       timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "source_entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "target_entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "type" text;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
-- Polymorphic endpoints (0041): entity columns become nullable; cell endpoints added.
ALTER TABLE "relations" ALTER COLUMN "source_entity_id" DROP NOT NULL;
ALTER TABLE "relations" ALTER COLUMN "target_entity_id" DROP NOT NULL;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "source_kind" text NOT NULL DEFAULT 'entity';
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "target_kind" text NOT NULL DEFAULT 'entity';
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "source_cell_id" uuid;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "target_cell_id" uuid;
-- History (0565): a state, the release facts and a successor, the same as
-- `links` (0495). See schema/relations.ts RELATION_STATES.
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "state" text NOT NULL DEFAULT 'active'
  CONSTRAINT "relations_state_check" CHECK ("state" IN ('active', 'released', 'voided'));
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz DEFAULT now();
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "released_at" timestamptz;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "released_by" text;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "release_reason" text;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "replaced_by_link_id" uuid
  REFERENCES "relations"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "idx_relations_replaced_by"
  ON "relations" ("replaced_by_link_id")
  WHERE "replaced_by_link_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "relations_source_entity_id_idx"
  ON "relations" ("source_entity_id");

CREATE INDEX IF NOT EXISTS "relations_target_entity_id_idx"
  ON "relations" ("target_entity_id");

CREATE INDEX IF NOT EXISTS "relations_workspace_id_idx"
  ON "relations" ("workspace_id");

CREATE INDEX IF NOT EXISTS "relations_type_idx"
  ON "relations" ("type");

-- 0137: belongs_to_project idempotency — the ON CONFLICT target for linkEntityToProject.
CREATE UNIQUE INDEX IF NOT EXISTS "relations_belongs_to_project_unique"
  ON "relations" ("source_entity_id", "target_entity_id")
  WHERE "type" = 'belongs_to_project'
    AND "source_entity_id" IS NOT NULL
    AND "target_entity_id" IS NOT NULL;

-- 0239: entity↔entity edge idempotency — makes relations.create's 23505 catch real.
-- TWO indexes because relations have two visibility regimes (access/registry.ts,
-- `nullWorkspaceMeans: "ownerPrivate"`): a workspace-scoped edge is ONE shared
-- fact and dedupes across owners; a pod-wide edge is OWNER-PRIVATE and must key
-- on user_id, or one user's row would block or delete another's.
-- See 0239_relations_edge_unique.sql.
CREATE UNIQUE INDEX IF NOT EXISTS "relations_entity_edge_ws_unique"
  ON "relations" ("source_entity_id", "target_entity_id", "type", "workspace_id")
  WHERE "source_kind" = 'entity'
    AND "target_kind" = 'entity'
    AND "source_entity_id" IS NOT NULL
    AND "target_entity_id" IS NOT NULL
    AND "workspace_id" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "relations_entity_edge_pod_unique"
  ON "relations" ("source_entity_id", "target_entity_id", "type", "user_id")
  WHERE "source_kind" = 'entity'
    AND "target_kind" = 'entity'
    AND "source_entity_id" IS NOT NULL
    AND "target_entity_id" IS NOT NULL
    AND "workspace_id" IS NULL;

-- ─── 16a. entity_facets (0174) ───────────────────────────────────────────────
-- Kind + Facets — role-profiles attached to entities. See 0174_entity_facets.sql.

CREATE TABLE IF NOT EXISTS "entity_facets" (
  "id"                  uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "entity_id"           uuid    NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "profile_id"          uuid    NOT NULL REFERENCES "profiles"("id") ON DELETE RESTRICT,
  "user_id"             text    NOT NULL,
  "workspace_id"        uuid,
  "context_entity_id"   uuid    REFERENCES "entities"("id") ON DELETE SET NULL,
  "status"              text,
  "properties"          jsonb   NOT NULL DEFAULT '{}',
  "metadata"            jsonb   NOT NULL DEFAULT '{}',
  "created_by_kind"     text,
  "created_by_user_id"  text REFERENCES "users"("id") ON DELETE SET NULL,
  "agent_user_id"       text REFERENCES "users"("id") ON DELETE SET NULL,
  -- FK added after "proposals" is created — see the guarded ADD CONSTRAINT at
  -- the end of section 28. Declaring it inline here fails on a FRESH database
  -- (42P01) because entity_facets is section ~17 and proposals is section 28.
  "source_proposal_id"  uuid,
  "correlation_id"      uuid,
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "deleted_at"          timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "profile_id" uuid REFERENCES "profiles"("id") ON DELETE RESTRICT;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "context_entity_id" uuid REFERENCES "entities"("id") ON DELETE SET NULL;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "properties" jsonb DEFAULT '{}';
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "created_by_kind" text;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "created_by_user_id" text REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "agent_user_id" text REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "source_proposal_id" uuid;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "correlation_id" uuid;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;

CREATE UNIQUE INDEX IF NOT EXISTS "entity_facets_entity_profile_ctx_ws_uniq"
  ON "entity_facets" (
    "entity_id",
    "profile_id",
    COALESCE("context_entity_id", '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE("workspace_id", '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "entity_facets_entity_id_idx"
  ON "entity_facets" ("entity_id")
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "entity_facets_profile_workspace_idx"
  ON "entity_facets" ("profile_id", "workspace_id")
  WHERE "deleted_at" IS NULL;

-- ─── 16b. cell_instances (0041) ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "cell_instances" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id"            text NOT NULL,
  "cell_type"          text NOT NULL,
  "config"             jsonb NOT NULL DEFAULT '{}'::jsonb,
  "name"               text,
  "is_template"        boolean NOT NULL DEFAULT false,
  "source_document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL,
  "created_by_kind"    text NOT NULL DEFAULT 'user',
  "trust_level"        text NOT NULL DEFAULT 'trusted',
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now()
);
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "workspace_id"       uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "user_id"            text;
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "cell_type"          text;
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "config"             jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "name"               text;
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "is_template"        boolean NOT NULL DEFAULT false;
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "source_document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL;
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "created_by_kind"    text NOT NULL DEFAULT 'user';
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "trust_level"        text NOT NULL DEFAULT 'trusted';
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "created_at"         timestamp with time zone NOT NULL DEFAULT now();
ALTER TABLE "cell_instances" ADD COLUMN IF NOT EXISTS "updated_at"         timestamp with time zone NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS "cell_instances_workspace_id_idx"
  ON "cell_instances" ("workspace_id");
CREATE INDEX IF NOT EXISTS "cell_instances_workspace_template_idx"
  ON "cell_instances" ("workspace_id", "is_template");
CREATE INDEX IF NOT EXISTS "cell_instances_cell_type_idx"
  ON "cell_instances" ("cell_type");

-- ─── 17. views ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "views" (
  "id"                  uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id"        uuid  REFERENCES "workspaces"("id") ON DELETE CASCADE,
  -- Bare uuid (NO inline FK): the `projects` table is created by a later
  -- migration (0151), not in this baseline — mirrors proposals.project_id (0138).
  -- The FK→projects(id) ON DELETE CASCADE is added by 0166 on existing pods.
  "project_id"          uuid,
  "user_id"             text  NOT NULL,
  "type"                text  NOT NULL,
  "category"            text  NOT NULL,
  "name"                text  NOT NULL,
  "description"         text,
  "scope_profile_ids"   uuid[],
  "scope_mode"          text,
  "query"               jsonb DEFAULT '{}',
  "config"              jsonb DEFAULT '{}',
  "filter"              jsonb DEFAULT '{}',
  "sort"                jsonb DEFAULT '{}',
  "columns"             jsonb DEFAULT '[]',
  "layout_config"       jsonb DEFAULT '{}',
  "document_id"         uuid  REFERENCES "documents"("id") ON DELETE SET NULL,
  "yjs_room_id"         text,
  "thumbnail_url"       text,
  "schema_snapshot"     jsonb,
  "snapshot_updated_at" timestamp with time zone,
  "embedded_view_ids"   uuid[],
  "metadata"            jsonb NOT NULL DEFAULT '{}',
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "project_id" uuid;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "type" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "category" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "scope_profile_ids" uuid[];
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "scope_mode" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "query" jsonb DEFAULT '{}';
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "config" jsonb DEFAULT '{}';
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "filter" jsonb DEFAULT '{}';
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "sort" jsonb DEFAULT '{}';
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "columns" jsonb DEFAULT '[]';
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "layout_config" jsonb DEFAULT '{}';
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "yjs_room_id" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "thumbnail_url" text;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "schema_snapshot" jsonb;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "snapshot_updated_at" timestamp with time zone;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "embedded_view_ids" uuid[];
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
-- 0276 exposure marker (the CHECK exposed_at ⇒ project_id is added by 0276).
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "exposed_at" timestamp with time zone;
ALTER TABLE "views" ADD COLUMN IF NOT EXISTS "exposed_by" text;

CREATE INDEX IF NOT EXISTS "views_workspace_id_idx"
  ON "views" ("workspace_id");

CREATE INDEX IF NOT EXISTS "views_user_id_idx"
  ON "views" ("user_id");

CREATE INDEX IF NOT EXISTS "views_type_idx"
  ON "views" ("type");

CREATE INDEX IF NOT EXISTS "views_project_id_idx"
  ON "views" ("project_id");

-- One canonical scoped surface per place for MARKED surfaces
-- (metadata.scopedSurface = 'true') only: per (type, workspace_id, project_id),
-- plus the owner for the pod place (no space, no project), so each person has
-- their own pod board. COALESCE the nullable scope columns to a sentinel so
-- NULL workspace / NULL project participate in uniqueness. Mirrors
-- 0573_views_scoped_surface_per_person_pod.sql (which replaced 0166's index).
CREATE UNIQUE INDEX IF NOT EXISTS "views_scoped_surface_uniq_idx"
  ON "views" (
    "type",
    COALESCE("workspace_id", '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE("project_id",   '00000000-0000-0000-0000-000000000000'::uuid),
    (CASE WHEN "workspace_id" IS NULL AND "project_id" IS NULL
          THEN "user_id" ELSE '' END)
  )
  WHERE ("metadata"->>'scopedSurface') = 'true';

-- ─── 18. channels ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "channels" (
  "id"                    uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"               text  NOT NULL,
  "workspace_id"          uuid,
  -- Bare uuid (NO inline FK): the `projects` table is created by a later
  -- migration (0151), not in this baseline — mirrors views.project_id (0166).
  -- The FK→projects(id) ON DELETE SET NULL is added by 0171 on existing pods.
  "project_id"            uuid,
  "title"                 text,
  "channel_type"          text  NOT NULL DEFAULT 'thread',
  "scope"                 text  NOT NULL DEFAULT 'workspace',
  "feed_scope"            text,
  "context_object_type"   text,
  "context_object_id"     uuid,
  "parent_channel_id"     uuid,
  "branched_from_message_id" uuid,
  "branch_purpose"        text,
  "agent_id"              text  NOT NULL DEFAULT 'orchestrator',
  "status"                text  NOT NULL DEFAULT 'active',
  "agent_type"            text  NOT NULL DEFAULT 'none',
  "agent_config"          jsonb,
  "mcp_server_id"         uuid[],
  "context_summary"       text,
  "result_summary"        text,
  "merged_into_state_id"  uuid,
  "external_source"       text,
  "external_channel_id"   text,
  "metadata"              jsonb,
  "created_at"            timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"            timestamp with time zone NOT NULL DEFAULT now(),
  "merged_at"             timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "project_id" uuid;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "channel_type" text DEFAULT 'thread';
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT 'workspace';
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "feed_scope" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "context_object_type" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "context_object_id" uuid;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "parent_channel_id" uuid;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "branched_from_message_id" uuid;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "branch_purpose" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "agent_id" text DEFAULT 'orchestrator';
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active';
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "agent_type" text DEFAULT 'none';
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "agent_config" jsonb;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "mcp_server_id" uuid[];
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "context_summary" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "result_summary" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "merged_into_state_id" uuid;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "external_source" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "external_channel_id" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "metadata" jsonb;
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "merged_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "channels_user_id_idx"
  ON "channels" ("user_id");

CREATE INDEX IF NOT EXISTS "channels_workspace_id_idx"
  ON "channels" ("workspace_id");

CREATE INDEX IF NOT EXISTS "channels_project_id_idx"
  ON "channels" ("project_id");

CREATE INDEX IF NOT EXISTS "channels_parent_channel_id_idx"
  ON "channels" ("parent_channel_id");

CREATE INDEX IF NOT EXISTS "channels_status_idx"
  ON "channels" ("status");

CREATE INDEX IF NOT EXISTS "channels_context_idx"
  ON "channels" ("context_object_type", "context_object_id")
  WHERE "context_object_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "channels_scope_idx"
  ON "channels" ("scope");

CREATE INDEX IF NOT EXISTS "channels_type_idx"
  ON "channels" ("channel_type");

-- Partial unique dedup key for channels created from external sidecars
-- (e.g. Open WebUI channel-sync). Mirrors 0017_channels_external_id.sql.
CREATE UNIQUE INDEX IF NOT EXISTS "channels_external_source_id_unique"
  ON "channels" ("external_source", "external_id")
  WHERE "external_id" IS NOT NULL;

-- `assigned_agent_id` (0012) — the uniqueness index below keys on it, but the
-- column was never carried into this baseline, so a FRESH database died here
-- with 42703. The FK to "agents" is deferred to section 32: agents is created
-- long after channels.
ALTER TABLE "channels" ADD COLUMN IF NOT EXISTS "assigned_agent_id" uuid;

-- V2 channel uniqueness — keyed on the LIVE `channel_type` column (0014 keyed
-- these on the retired `thread_kind`, so they enforced nothing; re-cut in
-- 0182_channel_dedup_and_uniqueness.sql). One active personal thread per
-- (user, agent), one workspace-group thread per (user, workspace), one proactive
-- feed per (user, workspace-bucket). These are the dedup targets the canonical
-- resolveChannel door's onConflictDoNothing upserts against.
CREATE UNIQUE INDEX IF NOT EXISTS "channels_user_agent_personal_uniq"
  ON "channels" ("user_id", "assigned_agent_id")
  WHERE "channel_type" = 'personal'
    AND "assigned_agent_id" IS NOT NULL
    AND "status" = 'active'
    -- Agent-INSTANCE threads (dedup'd on channel_members) are excluded — they
    -- share assigned_agent_id with the template DM. See 0182.
    AND ("metadata" ->> 'agentInstanceThread') IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "channels_user_workspace_group_uniq"
  ON "channels" ("user_id", "workspace_id")
  WHERE "channel_type" = 'thread'
    AND "context_object_type" = 'workspace'
    AND "status" = 'active';

-- Narrowed by 0210: automation run-recap channels are ALSO channel_type='feed'
-- (context_object_type='automation'); only the context-less proactive briefing
-- feed should be one-per-user, else automation-run creates collide (23505).
CREATE UNIQUE INDEX IF NOT EXISTS "channels_user_feed_uniq"
  ON "channels" ("user_id")
  WHERE "channel_type" = 'feed'
    AND "status" = 'active'
    AND "context_object_type" IS NULL;

-- 0279: ONE active object room per object per lens (ensureObjectChannel's
-- arbiter; the lens is metadata.lensWorkspaceId, absent = the shared room).
CREATE UNIQUE INDEX IF NOT EXISTS "channels_object_room_lens_uniq"
  ON "channels" (
    "context_object_type",
    "context_object_id",
    (COALESCE("metadata" ->> 'lensWorkspaceId', ''))
  )
  WHERE "channel_type" = 'group'
    AND "status" = 'active'
    AND "context_object_type" IN ('document', 'entity', 'track');

-- 0602: which object rooms a session holds (metadata.holder).
CREATE INDEX IF NOT EXISTS "channels_room_holder_idx"
  ON "channels" (("metadata" -> 'holder' ->> 'sessionId'))
  WHERE ("metadata" -> 'holder') IS NOT NULL;

-- 0393: ONE pending external channel (no provider chat id yet) per person,
-- tool and account — a channel with a person exists from the first draft.
CREATE UNIQUE INDEX IF NOT EXISTS "channels_external_pending_uniq"
  ON "channels" ("user_id", "external_source", "context_object_id",
                 (COALESCE("metadata" ->> 'accountId', '')))
  WHERE "channel_type" = 'external'
    AND "external_id" IS NULL
    AND "status" = 'active';

-- ─── 19. channel_connections + channel_link_tokens ───────────────────────────

CREATE TABLE IF NOT EXISTS "channel_connections" (
  "id"                  uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "channel"             text  NOT NULL,
  "channel_user_id"     text  NOT NULL,
  "user_id"             text  NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "workspace_id"        uuid  REFERENCES "workspaces"("id") ON DELETE SET NULL,
  "default_channel_id"  uuid  REFERENCES "channels"("id") ON DELETE SET NULL,
  "external_username"   text,
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "channel_connections_channel_user_unique" UNIQUE ("channel", "channel_user_id")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "channel" text;
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "channel_user_id" text;
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "user_id" text REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE SET NULL;
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "default_channel_id" uuid REFERENCES "channels"("id") ON DELETE SET NULL;
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "external_username" text;
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "channel_connections" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();


CREATE INDEX IF NOT EXISTS "channel_connections_user_idx"
  ON "channel_connections" ("user_id");

CREATE TABLE IF NOT EXISTS "channel_link_tokens" (
  "id"                  uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "token"               text  NOT NULL UNIQUE,
  "channel"             text  NOT NULL,
  "user_id"             text  NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "workspace_id"        uuid  REFERENCES "workspaces"("id") ON DELETE SET NULL,
  "default_channel_id"  uuid  REFERENCES "channels"("id") ON DELETE SET NULL,
  "expires_at"          timestamp with time zone NOT NULL,
  "used_at"             timestamp with time zone,
  "created_at"          timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "token" text;
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "channel" text;
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "user_id" text REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE SET NULL;
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "default_channel_id" uuid REFERENCES "channels"("id") ON DELETE SET NULL;
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "used_at" timestamp with time zone;
ALTER TABLE "channel_link_tokens" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();


CREATE INDEX IF NOT EXISTS "channel_link_tokens_user_idx"
  ON "channel_link_tokens" ("user_id");

-- ─── 20. channel_context_items ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "channel_context_items" (
  "id"                uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "channel_id"        uuid  NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "object_type"       text  NOT NULL,
  "object_id"         uuid  NOT NULL,
  "relationship_type" text  NOT NULL,
  "conflict_status"   text  NOT NULL DEFAULT 'none',
  "source_message_id" uuid,
  "relevance_score"   real,
  "user_id"           text  NOT NULL,
  "workspace_id"      uuid  NOT NULL,
  "created_at"        timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "channel_context_unique" UNIQUE (
    "channel_id", "object_id", "object_type", "relationship_type"
  )
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "channel_id" uuid REFERENCES "channels"("id") ON DELETE CASCADE;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "object_type" text;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "object_id" uuid;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "relationship_type" text;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "conflict_status" text DEFAULT 'none';
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "source_message_id" uuid;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "relevance_score" real;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "channel_context_items" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "channel_context_channel_idx"
  ON "channel_context_items" ("channel_id");

CREATE INDEX IF NOT EXISTS "channel_context_object_idx"
  ON "channel_context_items" ("object_type", "object_id");

CREATE INDEX IF NOT EXISTS "channel_context_user_idx"
  ON "channel_context_items" ("user_id");

CREATE INDEX IF NOT EXISTS "channel_context_workspace_idx"
  ON "channel_context_items" ("workspace_id");

CREATE INDEX IF NOT EXISTS "channel_context_conflict_idx"
  ON "channel_context_items" ("conflict_status");

-- ─── 20b. channel_members (0036) ─────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "channel_members" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "channel_id"   uuid NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "member_id"    text NOT NULL,
  "member_kind"  text NOT NULL,
  "role"         text NOT NULL DEFAULT 'member',
  "can_draft"    boolean NOT NULL DEFAULT true,
  "can_propose"  boolean NOT NULL DEFAULT true,
  "can_act"      boolean NOT NULL DEFAULT false,
  "added_by"     text,
  "last_read_at" timestamp with time zone,
  "created_at"   timestamp with time zone NOT NULL DEFAULT now()
);

-- 0104: last_read_at (if table already existed without it)
ALTER TABLE "channel_members" ADD COLUMN IF NOT EXISTS "last_read_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "channel_members_channel_id_idx"
  ON "channel_members" ("channel_id");

CREATE INDEX IF NOT EXISTS "channel_members_member_id_idx"
  ON "channel_members" ("member_id");

CREATE UNIQUE INDEX IF NOT EXISTS "channel_members_channel_member_unique"
  ON "channel_members" ("channel_id", "member_id");

-- ─── 20c. message_reactions (0103) — moved after section 24 "messages"; its
--          FK references "messages" which is created later in this file. ─────

-- ─── 21. sessions ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "sessions" (
  "id"                  uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "channel_id"          uuid    NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "started_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "ended_at"            timestamp with time zone,
  "last_activity_at"    timestamp with time zone,
  "bootstrap_state_id"  uuid,
  "produced_state_id"   uuid,
  "total_tokens_used"   integer DEFAULT 0,
  "message_count"       integer DEFAULT 0,
  "compaction_count"    integer DEFAULT 0,
  "status"              text    NOT NULL DEFAULT 'active'
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "channel_id" uuid REFERENCES "channels"("id") ON DELETE CASCADE;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "started_at" timestamp with time zone DEFAULT now();
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "ended_at" timestamp with time zone;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "last_activity_at" timestamp with time zone;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "bootstrap_state_id" uuid;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "produced_state_id" uuid;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "total_tokens_used" integer DEFAULT 0;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "message_count" integer DEFAULT 0;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "compaction_count" integer DEFAULT 0;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active';

CREATE INDEX IF NOT EXISTS "sessions_channel_id_idx"
  ON "sessions" ("channel_id");

CREATE INDEX IF NOT EXISTS "sessions_channel_status_idx"
  ON "sessions" ("channel_id", "status");

CREATE INDEX IF NOT EXISTS "sessions_started_at_idx"
  ON "sessions" ("channel_id", "started_at");

-- ─── 22. compacted_states ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "compacted_states" (
  "id"                      uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "channel_id"              uuid    NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "session_id"              uuid    REFERENCES "sessions"("id") ON DELETE SET NULL,
  "version"                 integer NOT NULL DEFAULT 1,
  "identity_block"          text    NOT NULL DEFAULT '',
  "user_model_block"        text    NOT NULL DEFAULT '',
  "continuity_block"        text    NOT NULL DEFAULT '',
  "active_goals_block"      text    NOT NULL DEFAULT '',
  "entity_context_block"    text    NOT NULL DEFAULT '',
  "raw_token_count"         integer,
  "compressed_token_count"  integer,
  "compaction_model"        text,
  "metadata"                jsonb,
  "created_at"              timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "compacted_states_channel_version_unique" UNIQUE ("channel_id", "version")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "channel_id" uuid REFERENCES "channels"("id") ON DELETE CASCADE;
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "session_id" uuid REFERENCES "sessions"("id") ON DELETE SET NULL;
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1;
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "identity_block" text DEFAULT '';
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "user_model_block" text DEFAULT '';
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "continuity_block" text DEFAULT '';
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "active_goals_block" text DEFAULT '';
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "entity_context_block" text DEFAULT '';
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "raw_token_count" integer;
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "compressed_token_count" integer;
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "compaction_model" text;
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "metadata" jsonb;
ALTER TABLE "compacted_states" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();


-- Add FK from sessions → compacted_states (after both tables exist)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'sessions' AND constraint_name = 'sessions_bootstrap_state_id_fkey'
  ) THEN
    ALTER TABLE "sessions"
      ADD CONSTRAINT "sessions_bootstrap_state_id_fkey"
      FOREIGN KEY ("bootstrap_state_id") REFERENCES "compacted_states"("id") ON DELETE SET NULL;
  END IF;
END; $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'sessions' AND constraint_name = 'sessions_produced_state_id_fkey'
  ) THEN
    ALTER TABLE "sessions"
      ADD CONSTRAINT "sessions_produced_state_id_fkey"
      FOREIGN KEY ("produced_state_id") REFERENCES "compacted_states"("id") ON DELETE SET NULL;
  END IF;
END; $$;

-- Add FK from channels → compacted_states (merged_into_state_id)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'channels' AND constraint_name = 'channels_merged_into_state_id_fkey'
  ) THEN
    ALTER TABLE "channels"
      ADD CONSTRAINT "channels_merged_into_state_id_fkey"
      FOREIGN KEY ("merged_into_state_id") REFERENCES "compacted_states"("id") ON DELETE SET NULL;
  END IF;
END; $$;

-- ─── 23. inbox_items ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "inbox_items" (
  "id"            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"       text          NOT NULL,
  "workspace_id"  uuid          NOT NULL,
  "provider"      varchar(50)   NOT NULL,
  "account"       varchar(255)  NOT NULL,
  "external_id"   varchar(500)  NOT NULL,
  "deep_link"     text,
  "type"          varchar(50)   NOT NULL,
  "title"         text          NOT NULL,
  "preview"       text,
  "timestamp"     timestamp with time zone NOT NULL,
  "status"        varchar(20)   DEFAULT 'unread',
  "snoozed_until" timestamp with time zone,
  "priority"      varchar(20),
  "tags"          text[],
  "data"          jsonb         NOT NULL DEFAULT '{}',
  "processed_at"  timestamp with time zone,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"    timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "provider" varchar(50);
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "account" varchar(255);
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "external_id" varchar(500);
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "deep_link" text;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "type" varchar(50);
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "preview" text;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "timestamp" timestamp with time zone;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "status" varchar(20) DEFAULT 'unread';
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "snoozed_until" timestamp with time zone;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "priority" varchar(20);
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "tags" text[];
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "data" jsonb DEFAULT '{}';
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "processed_at" timestamp with time zone;
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "inbox_items" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_inbox_user_status"
  ON "inbox_items" ("user_id", "status");

CREATE INDEX IF NOT EXISTS "idx_inbox_provider"
  ON "inbox_items" ("provider");

CREATE INDEX IF NOT EXISTS "idx_inbox_timestamp"
  ON "inbox_items" ("user_id", "timestamp");

CREATE INDEX IF NOT EXISTS "idx_inbox_snoozed"
  ON "inbox_items" ("user_id", "snoozed_until");

CREATE INDEX IF NOT EXISTS "idx_inbox_priority"
  ON "inbox_items" ("user_id", "priority");

CREATE UNIQUE INDEX IF NOT EXISTS "idx_inbox_external_unique"
  ON "inbox_items" ("user_id", "provider", "external_id")
  WHERE "provider" IS NOT NULL AND "external_id" IS NOT NULL;

-- ─── 24. messages ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "messages" (
  "id"               uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "channel_id"       uuid  NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "parent_id"        uuid,
  "role"             text  NOT NULL,
  "author_type"      text  NOT NULL DEFAULT 'human',
  "message_category" text  NOT NULL DEFAULT 'chat',
  "external_source"  text,
  "inbox_item_id"    uuid  REFERENCES "inbox_items"("id") ON DELETE SET NULL,
  "content"          text  NOT NULL,
  "metadata"         jsonb,
  "user_id"          text  NOT NULL,
  "timestamp"        timestamp with time zone NOT NULL DEFAULT now(),
  "previous_hash"    text,
  "hash"             text  NOT NULL,
  "session_id"       uuid  REFERENCES "sessions"("id") ON DELETE SET NULL,
  "deleted_at"       timestamp with time zone,
  "edited_at"        timestamp with time zone,
  "ephemeral"        boolean NOT NULL DEFAULT false,
  "resolved_at"      timestamp with time zone,
  "resolved_by"      text,
  -- 0393: a channel with a person — direction, delivery, provider message id.
  "direction"        text CONSTRAINT "messages_direction_check"
                       CHECK ("direction" IS NULL OR "direction" IN ('inbound', 'outbound')),
  "delivery_status"  text CONSTRAINT "messages_delivery_status_check"
                       CHECK ("delivery_status" IS NULL
                         OR "delivery_status" IN ('sent', 'delivered', 'read', 'failed')),
  "external_message_id" text
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "channel_id" uuid REFERENCES "channels"("id") ON DELETE CASCADE;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "parent_id" uuid;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "role" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "author_type" text DEFAULT 'human';
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "message_category" text DEFAULT 'chat';
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "external_source" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "inbox_item_id" uuid REFERENCES "inbox_items"("id") ON DELETE SET NULL;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "content" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "metadata" jsonb;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "timestamp" timestamp with time zone DEFAULT now();
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "previous_hash" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "hash" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "session_id" uuid REFERENCES "sessions"("id") ON DELETE SET NULL;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "edited_at" timestamp with time zone;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "ephemeral" boolean NOT NULL DEFAULT false;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "resolved_at" timestamp with time zone;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "resolved_by" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "direction" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "delivery_status" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "external_message_id" text;

-- 0279: the unresolved-comment count per object room.
CREATE INDEX IF NOT EXISTS "messages_open_comment_root_idx"
  ON "messages" ("channel_id")
  WHERE "parent_id" IS NULL
    AND "resolved_at" IS NULL
    AND "deleted_at" IS NULL
    AND ("metadata" -> 'anchor') IS NOT NULL;

CREATE INDEX IF NOT EXISTS "messages_channel_id_idx"
  ON "messages" ("channel_id");

-- ─── 24b. message_reactions (0103) — placed after "messages" (FK dependency) ──

CREATE TABLE IF NOT EXISTS "message_reactions" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "message_id"  uuid NOT NULL REFERENCES "messages"("id") ON DELETE CASCADE,
  "user_id"     text NOT NULL,
  "emoji"       text NOT NULL,
  "created_at"  timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "message_reactions_unique" UNIQUE ("message_id", "user_id", "emoji")
);

CREATE INDEX IF NOT EXISTS "message_reactions_message_id_idx"
  ON "message_reactions" ("message_id");

CREATE INDEX IF NOT EXISTS "messages_inbox_item_idx"
  ON "messages" ("inbox_item_id");

CREATE INDEX IF NOT EXISTS "messages_ext_source_idx"
  ON "messages" ("external_source");

CREATE INDEX IF NOT EXISTS "messages_session_id_idx"
  ON "messages" ("session_id");

CREATE INDEX IF NOT EXISTS "messages_channel_timestamp_idx"
  ON "messages" ("channel_id", "timestamp");

-- 0218: global unique on hash — race-safe inbound claim + tamper uniqueness.
-- Dual-use (inbound dedup vs computeMessageHash) is OK: both are sha256 hex;
-- tamper includes UUID id so legitimate rows never collide intentionally.
CREATE UNIQUE INDEX IF NOT EXISTS "messages_hash_unique"
  ON "messages" ("hash");

-- 0393: one row per provider message per channel (an echo of a message the
-- pod sent never doubles it).
CREATE UNIQUE INDEX IF NOT EXISTS "messages_channel_ext_msg_uniq"
  ON "messages" ("channel_id", "external_message_id")
  WHERE "external_message_id" IS NOT NULL;

-- Add FK from channel_context_items → messages (now that messages table exists)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'channel_context_items'
      AND constraint_name = 'channel_context_items_source_message_id_fkey'
  ) THEN
    ALTER TABLE "channel_context_items"
      ADD CONSTRAINT "channel_context_items_source_message_id_fkey"
      FOREIGN KEY ("source_message_id") REFERENCES "messages"("id") ON DELETE SET NULL;
  END IF;
END; $$;

-- Add FK from channels → messages (branched_from_message_id)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'channels'
      AND constraint_name = 'channels_branched_from_message_id_fkey'
  ) THEN
    ALTER TABLE "channels"
      ADD CONSTRAINT "channels_branched_from_message_id_fkey"
      FOREIGN KEY ("branched_from_message_id") REFERENCES "messages"("id") ON DELETE SET NULL;
  END IF;
END; $$;

-- ─── 25. message_links ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "message_links" (
  "id"                uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "message_id"        uuid  NOT NULL REFERENCES "messages"("id") ON DELETE CASCADE,
  "target_type"       text  NOT NULL,
  "target_id"         uuid  NOT NULL,
  "relationship_type" text  NOT NULL,
  "position"          jsonb,
  "metadata"          jsonb,
  "user_id"           text  NOT NULL,
  "workspace_id"      uuid  NOT NULL,
  "created_at"        timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "message_id" uuid REFERENCES "messages"("id") ON DELETE CASCADE;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "target_type" text;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "target_id" uuid;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "relationship_type" text;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "position" jsonb;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "metadata" jsonb;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "message_links" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "message_links_message_id_idx"
  ON "message_links" ("message_id");

CREATE INDEX IF NOT EXISTS "message_links_target_idx"
  ON "message_links" ("target_type", "target_id");

CREATE INDEX IF NOT EXISTS "message_links_relationship_idx"
  ON "message_links" ("relationship_type");

CREATE INDEX IF NOT EXISTS "message_links_user_id_idx"
  ON "message_links" ("user_id");

CREATE INDEX IF NOT EXISTS "message_links_workspace_id_idx"
  ON "message_links" ("workspace_id");

-- ─── 26. intelligence_commands ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "intelligence_commands" (
  "id"                           uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by"                   text    NOT NULL,
  "title"                        text    NOT NULL,
  "prompt_template"              text    NOT NULL,
  "compiled_template_ast"        jsonb,
  "derived_inputs"               jsonb,
  "input_overrides"              jsonb,
  "allowed_tools"                jsonb,
  "allowed_entity_types"         jsonb,
  "max_entities_created_per_run" integer,
  "can_create_views"             boolean NOT NULL DEFAULT false,
  "output_mode"                  text    NOT NULL DEFAULT 'text',
  "permissions_profile"          text    NOT NULL DEFAULT 'propose_writes',
  "shared_scope"                 text    NOT NULL DEFAULT 'workspace',
  "created_at"                   timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"                   timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "prompt_template" text;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "compiled_template_ast" jsonb;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "derived_inputs" jsonb;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "input_overrides" jsonb;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "allowed_tools" jsonb;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "allowed_entity_types" jsonb;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "max_entities_created_per_run" integer;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "can_create_views" boolean DEFAULT false;
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "output_mode" text DEFAULT 'text';
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "permissions_profile" text DEFAULT 'propose_writes';
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "shared_scope" text DEFAULT 'workspace';
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "intelligence_commands" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "intelligence_commands_workspace_id_idx"
  ON "intelligence_commands" ("workspace_id");

CREATE INDEX IF NOT EXISTS "intelligence_commands_created_by_idx"
  ON "intelligence_commands" ("created_by");

-- ─── 27. command_runs ────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "command_runs" (
  "id"                         uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "thread_id"                  uuid  NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
  "command_id"                 uuid  NOT NULL REFERENCES "intelligence_commands"("id") ON DELETE CASCADE,
  "workspace_id"               uuid  NOT NULL,
  "user_id"                    text  NOT NULL,
  "permissions_snapshot"       jsonb,
  "inputs"                     jsonb,
  "selection_context_snapshot" jsonb,
  "output_summary"             text,
  "proposed_actions"           jsonb,
  "approved_actions"           jsonb,
  "status"                     text  NOT NULL DEFAULT 'running',
  "started_at"                 timestamp with time zone NOT NULL DEFAULT now(),
  "completed_at"               timestamp with time zone,
  "error_message"              text
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "thread_id" uuid REFERENCES "channels"("id") ON DELETE CASCADE;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "command_id" uuid REFERENCES "intelligence_commands"("id") ON DELETE CASCADE;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "permissions_snapshot" jsonb;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "inputs" jsonb;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "selection_context_snapshot" jsonb;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "output_summary" text;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "proposed_actions" jsonb;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "approved_actions" jsonb;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'running';
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "started_at" timestamp with time zone DEFAULT now();
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "completed_at" timestamp with time zone;
ALTER TABLE "command_runs" ADD COLUMN IF NOT EXISTS "error_message" text;

CREATE INDEX IF NOT EXISTS "command_runs_command_id_idx"
  ON "command_runs" ("command_id");

CREATE INDEX IF NOT EXISTS "command_runs_workspace_id_idx"
  ON "command_runs" ("workspace_id");

CREATE INDEX IF NOT EXISTS "command_runs_user_id_idx"
  ON "command_runs" ("user_id");

CREATE INDEX IF NOT EXISTS "command_runs_thread_id_idx"
  ON "command_runs" ("thread_id");

CREATE INDEX IF NOT EXISTS "command_runs_started_at_idx"
  ON "command_runs" ("started_at");

-- ─── 28. proposals ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "proposals" (
  "id"                uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id"      text  NOT NULL,
  "target_type"       text  NOT NULL,
  "target_id"         text  NOT NULL,
  "proposal_type"     text  NOT NULL,
  "data"              jsonb NOT NULL,
  "status"            text  NOT NULL DEFAULT 'pending',
  "created_by"        text,
  "proposed_by_user_id" text,
  "subject_user_id"   text,
  "thread_id"         uuid  REFERENCES "channels"("id") ON DELETE SET NULL,
  "command_run_id"    uuid  REFERENCES "command_runs"("id") ON DELETE SET NULL,
  "source_message_id" uuid  REFERENCES "messages"("id") ON DELETE SET NULL,
  "agent_user_id"     text  REFERENCES "users"("id") ON DELETE SET NULL,
  "expires_at"        timestamp with time zone,
  "reviewed_by"       text,
  "reviewed_at"       timestamp with time zone,
  "external_dispatched_at" timestamp with time zone,
  "rejection_reason"  text,
  "reason_code"       text,
  "governance_reason" text,
  "app_id"            text,
  "api_key_id"        uuid,
  "comments"          jsonb DEFAULT '[]',
  "created_at"        timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"        timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "workspace_id" text;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "target_type" text;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "target_id" text;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "proposal_type" text;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "data" jsonb;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending';
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "proposed_by_user_id" text;  -- 0181 (human proposer identity)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "subject_user_id" text;  -- 0248 (the HUMAN this proposal is FOR — the owner floor; distinct from the overloaded created_by and from proposed_by_user_id)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "thread_id" uuid REFERENCES "channels"("id") ON DELETE SET NULL;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "command_run_id" uuid REFERENCES "command_runs"("id") ON DELETE SET NULL;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "source_message_id" uuid REFERENCES "messages"("id") ON DELETE SET NULL;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "agent_user_id" text REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "correlation_id" uuid;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "requested_event_id" uuid;
-- (proposals.session_id REFERENCES focus_sessions — added after the
--  focus_sessions section below; FK target is created later in this file.)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "project_id" uuid;  -- 0138 (project lens-context)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "step_run_id" uuid;  -- 0198 (workflow attribution: soft ref → automation_step_runs)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "node_id" text;  -- 0198 (workflow attribution: producing flow node)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "revision_history" jsonb NOT NULL DEFAULT '[]'::jsonb;  -- 0198 (edit before/after history)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "dedup_hash" text;  -- 0208 (agent-proposal exact-match dedup hash)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "reviewed_by" text;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp with time zone;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "external_dispatched_at" timestamp with time zone;  -- 0209 (at-most-once external dispatch claim)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "rejection_reason" text;
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "reason_code" text;  -- 0232 (structured rejection cause; app-level enum, free-text fallback stays)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "governance_reason" text;  -- 0238 (structured governance cause at creation; PROPOSE_REASON key, distinct from rejection reason_code)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "app_id" text;  -- 0310 (the app's public_id whose key filed this proposal; attribution only, no FK)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "api_key_id" uuid;  -- 0346 (the api_keys.id the filing request authenticated with; attribution only, no FK)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "comments" jsonb DEFAULT '[]';
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_proposals_workspace_status"
  ON "proposals" ("workspace_id", "status");
CREATE INDEX IF NOT EXISTS "idx_proposals_subject_user_status"
  ON "proposals" ("subject_user_id", "status");  -- 0248

CREATE INDEX IF NOT EXISTS "idx_proposals_target"
  ON "proposals" ("target_type", "target_id");

CREATE INDEX IF NOT EXISTS "idx_proposals_thread_id"
  ON "proposals" ("thread_id");

CREATE INDEX IF NOT EXISTS "idx_proposals_step_run_id"
  ON "proposals" ("step_run_id")
  WHERE "step_run_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_proposals_command_run_id"
  ON "proposals" ("command_run_id");

CREATE INDEX IF NOT EXISTS "idx_proposals_source_message_id"
  ON "proposals" ("source_message_id");

CREATE INDEX IF NOT EXISTS "proposals_project_id_idx"
  ON "proposals" ("project_id");

CREATE INDEX IF NOT EXISTS "idx_proposals_created_by"
  ON "proposals" ("created_by");

CREATE INDEX IF NOT EXISTS "idx_proposals_thread_status"
  ON "proposals" ("thread_id", "status");

CREATE INDEX IF NOT EXISTS "idx_proposals_agent_user_id"
  ON "proposals" ("agent_user_id");

CREATE INDEX IF NOT EXISTS "proposals_correlation_id_idx"
  ON "proposals" ("correlation_id");

-- 0208: at-most-one PENDING agent proposal per normalized change (dedup hash).
CREATE UNIQUE INDEX IF NOT EXISTS "proposals_agent_dedup_uq"
  ON "proposals" ("dedup_hash")
  WHERE status = 'pending' AND agent_user_id IS NOT NULL AND dedup_hash IS NOT NULL;

-- 0490: pending requests by filing time (the expiry sweep's bound).
CREATE INDEX IF NOT EXISTS "idx_proposals_pending_created_at"
  ON "proposals" ("created_at")
  WHERE "status" = 'pending';

-- 0519: the applied rows that can land an automation or a playbook (the
-- needs-you landed read; LANDABLE_APPLIED_PREDICATE).
CREATE INDEX IF NOT EXISTS "idx_proposals_landable_applied"
  ON "proposals" ("updated_at" DESC)
  WHERE "status" IN ('approved', 'auto_approved') AND ("target_type" IN ('automation', 'playbook') OR ("data" -> 'materialized') ?| ARRAY['automationIds', 'playbookIds'] OR ("data" -> 'landed') @> '[{"kind":"automation"}]'::jsonb OR ("data" -> 'landed') @> '[{"kind":"playbook"}]'::jsonb);

-- 0393: a channel's pending proposed messages (data->>'channelId').
CREATE INDEX IF NOT EXISTS "proposals_msg_channel_idx"
  ON "proposals" (("data" ->> 'channelId'))
  WHERE "proposal_type" = 'messaging.external.send'
    AND "status" = 'pending';

-- (idx_proposals_session_id moved next to the proposals.session_id ALTER
--  after the focus_sessions section below.)

-- entity_facets.source_proposal_id FK — deferred to here because entity_facets
-- is created in section 17, long before "proposals" exists. Declaring it inline
-- up there made 0000_baseline_schema.sql fail on any FRESH database with
-- 42P01 "relation \"proposals\" does not exist", which is why the CI smoke test
-- (which always starts from an empty DB) could never publish an image while
-- existing databases migrated fine.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'entity_facets'
      AND constraint_name = 'entity_facets_source_proposal_id_fkey'
  ) THEN
    ALTER TABLE "entity_facets"
      ADD CONSTRAINT "entity_facets_source_proposal_id_fkey"
      FOREIGN KEY ("source_proposal_id") REFERENCES "proposals"("id") ON DELETE SET NULL;
  END IF;
END; $$;

-- "Later" on a request, per person (migration 0381, founder decision G3) —
-- mirrors 0381_governance_deny_and_request_later.sql. It sits here, beside the
-- table it references, so every slice of this file that reaches it has
-- "proposals" already. (Its `deny` verdict value sits beside the
-- governance_verdict type below.)
CREATE TABLE IF NOT EXISTS "proposal_snoozes" (
  "proposal_id"    uuid NOT NULL REFERENCES "proposals"("id") ON DELETE CASCADE,
  "user_id"        text NOT NULL,
  "snoozed_until"  timestamptz NOT NULL,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("proposal_id", "user_id")
);
CREATE INDEX IF NOT EXISTS "proposal_snoozes_user_idx"
  ON "proposal_snoozes" ("user_id", "snoozed_until");

-- ─── 29. knowledge_facts ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "knowledge_facts" (
  "id"                uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"           text  NOT NULL,
  "fact"              text  NOT NULL,
  "source_entity_id"  uuid,
  "source_message_id" uuid,
  "confidence"        real  NOT NULL DEFAULT 0.5,
  "embedding"         vector(1536) NOT NULL,
  "created_at"        timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "fact" text;
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "source_entity_id" uuid;
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "source_message_id" uuid;
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "confidence" real DEFAULT 0.5;
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "embedding" vector(1536);
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "access_count" integer NOT NULL DEFAULT 0;
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "last_accessed_at" timestamp with time zone;
ALTER TABLE "knowledge_facts" ADD COLUMN IF NOT EXISTS "relevance_score" real NOT NULL DEFAULT 1.0;
CREATE INDEX IF NOT EXISTS idx_knowledge_facts_relevance ON "knowledge_facts"(relevance_score DESC) WHERE relevance_score < 1.0;
-- 0216: race-fix dedup columns + unique index (see migration for rationale)
ALTER TABLE "knowledge_facts"
  ADD COLUMN IF NOT EXISTS "fact_hash" text
  GENERATED ALWAYS AS (encode(digest(fact, 'sha256'), 'hex')) STORED;
-- dedup_bucket is a DEFAULTed plain column, NOT generated: extract(epoch FROM
-- timestamptz) is STABLE, not IMMUTABLE, so it can't back a generated column (42P17).
-- ADD without default (existing rows -> NULL, distinct in the unique index), THEN
-- SET DEFAULT so only future inserts get the 600s bucket.
ALTER TABLE "knowledge_facts"
  ADD COLUMN IF NOT EXISTS "dedup_bucket" bigint;
ALTER TABLE "knowledge_facts"
  ALTER COLUMN "dedup_bucket" SET DEFAULT floor(extract(epoch FROM now()) / 600);
-- `fact_hash` / `dedup_bucket` (0216) — the unique index below keys on both, but
-- neither column was carried into this baseline. Verbatim from
-- 0216_knowledge_facts_dedup.sql, including the ADD-then-SET-DEFAULT order (a
-- default at ADD time would backfill every row to one bucket and make
-- pre-existing duplicates collide when the unique index is built).
ALTER TABLE "knowledge_facts"
  ADD COLUMN IF NOT EXISTS "fact_hash" text
  GENERATED ALWAYS AS (encode(digest(fact, 'sha256'), 'hex')) STORED;

ALTER TABLE "knowledge_facts"
  ADD COLUMN IF NOT EXISTS "dedup_bucket" bigint;

ALTER TABLE "knowledge_facts"
  ALTER COLUMN "dedup_bucket" SET DEFAULT floor(extract(epoch FROM now()) / 600);

CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_facts_dedup_uq"
  ON "knowledge_facts" ("user_id", "fact_hash", "dedup_bucket");

-- ─── 30. skills ──────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "skills" (
  "id"              uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"         text    NOT NULL,
  -- 0445: the agent that authored it (the actor); NULL for a person's own.
  "agent_user_id"   text    REFERENCES "users"("id") ON DELETE SET NULL,
  "workspace_id"    uuid    REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "kind"            text    NOT NULL DEFAULT 'code',
  "scope"           text    NOT NULL DEFAULT 'pod',
  "agent_types"     jsonb,
  "name"            text    NOT NULL,
  "description"     text,
  "code"            text    NOT NULL,
  "parameters"      jsonb,
  "category"        text,
  "execution_mode"  text    NOT NULL DEFAULT 'sync',
  "timeout_seconds" integer DEFAULT 30,
  "status"          text    NOT NULL DEFAULT 'active',
  "approved"        boolean NOT NULL DEFAULT false,
  "error_message"   text,
  "metadata"        jsonb   NOT NULL DEFAULT '{}',
  "created_at"      timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"      timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'code';
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT 'pod';
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "agent_types" jsonb;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "code" text;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "parameters" jsonb;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "category" text;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "execution_mode" text DEFAULT 'sync';
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "timeout_seconds" integer DEFAULT 30;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active';
-- Per-capability approval gate (mig 0143).
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "document_ids" text[] DEFAULT '{}';
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "body_document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL;
-- Two-tier capability execution: declarative provider-verb spec (mig 0156).
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "provider_spec" jsonb;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "approved" boolean NOT NULL DEFAULT false;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "error_message" text;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
-- AI teaching substrate (mig 0183).
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "teaches_tools" text[] NOT NULL DEFAULT '{}';
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "skill_group" text;
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "always_on" boolean NOT NULL DEFAULT false;
-- 0254: proof-it-ran. NULL = the skill has never completed a real run.
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "proven_at" timestamptz;
-- 0292: the skill's OWN routing intent (the `capability_intents` vocabulary).
-- Routing only, never authorization: it resolves to a concrete verb id and the
-- grant gate then decides on that verb. Nullable + no FK — the vocabulary is
-- open, and null means "declares none". The skill row is the carrier because a
-- definition declaring `tools: []` (all of Synap Core's builtins) has no tool
-- row to hang a verb catalog on. See migrations/0292_skills_intent.sql.
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "intent" text;
-- 0368: how this verb's parameters are read from its intent's input (NULL =
-- not offered to apps for the intent). A RE_APPROVAL field.
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "input_map" jsonb;
-- 0610: what this verb offers for something typed (NULL = nothing). Not a
-- RE_APPROVAL field.
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "offer" jsonb;
-- 0330: the URL patterns a READER verb declares (`urls` in the catalog; grammar
-- in `@synap-core/types/url-read`). NULL = not a reader. A RE_APPROVAL field.
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "url_patterns" text[];
-- 0554: the per-skill version counter (bumped by a trigger 0554 creates).
ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "revision" integer NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS "skills_user_id_idx"     ON "skills" ("user_id");
CREATE INDEX IF NOT EXISTS "skills_agent_user_id_idx" ON "skills" ("agent_user_id");
CREATE INDEX IF NOT EXISTS "skills_workspace_id_idx" ON "skills" ("workspace_id");
CREATE INDEX IF NOT EXISTS "skills_status_idx"       ON "skills" ("status");
CREATE INDEX IF NOT EXISTS "idx_skills_approved"     ON "skills" ("approved");
CREATE INDEX IF NOT EXISTS "idx_skills_teaches_tools" ON "skills" USING GIN ("teaches_tools");
CREATE INDEX IF NOT EXISTS "skills_kind_idx"         ON "skills" ("kind");
CREATE INDEX IF NOT EXISTS "skills_name_idx"         ON "skills" ("name");

-- 0554: one immutable row per change of a skill's content (0554 creates the
-- triggers that write it and keep it append-only, and backfills). Mirrors
-- 0554_skill_versions.sql's table. Kept beside `skills`, not at the end of the
-- file: tests apply slices of the file's tail to a database without `skills`.
CREATE TABLE IF NOT EXISTS "skill_versions" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "skill_id"       uuid NOT NULL REFERENCES "skills"("id") ON DELETE CASCADE,
  "revision"       integer NOT NULL CHECK ("revision" >= 1),
  "content_hash"   text NOT NULL,
  "name"           text NOT NULL,
  "description"    text,
  "body"           text,
  "code"           text,
  "category"       text,
  "scope"          text,
  "status"         text,
  "approved"       boolean,
  "metadata"       jsonb,
  "author_id"      text,
  "actor_agent_id" text,
  "session_id"     uuid,
  "proposal_id"    uuid,
  "reason"         text,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "skill_versions_skill_revision_uq"
  ON "skill_versions" ("skill_id", "revision");

-- ─── 31. (retired) skill_triggers ────────────────────────────────────────────
-- Skill triggers are now plain `automations` rows (unified trigger SSoT).
-- The table is dropped by migration 0141; intentionally no CREATE here.

-- ─── 32. agents ──────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "agents" (
  "id"                  text    PRIMARY KEY,
  "name"                text    NOT NULL,
  "description"         text,
  "created_by"          text    NOT NULL,
  "user_id"             text,
  "llm_provider"        text    NOT NULL DEFAULT 'claude',
  "llm_model"           text    NOT NULL,
  "capabilities"        text[]  NOT NULL,
  "system_prompt"       text    NOT NULL,
  "tools_config"        jsonb,
  "execution_mode"      text    NOT NULL DEFAULT 'simple',
  "max_iterations"      integer DEFAULT 5,
  "timeout_seconds"     integer DEFAULT 30,
  "weight"              decimal(5, 2) DEFAULT 1.0,
  "performance_metrics" jsonb,
  "active"              boolean NOT NULL DEFAULT true,
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "llm_provider" text DEFAULT 'claude';
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "llm_model" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "capabilities" text[];
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "system_prompt" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "tools_config" jsonb;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "execution_mode" text DEFAULT 'simple';
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "max_iterations" integer DEFAULT 5;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "timeout_seconds" integer DEFAULT 30;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "weight" decimal(5, 2) DEFAULT 1.0;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "performance_metrics" jsonb;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "active" boolean DEFAULT true;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "agents_created_by_idx" ON "agents" ("created_by");
CREATE INDEX IF NOT EXISTS "agents_user_id_idx"    ON "agents" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_agents_active"      ON "agents" ("active");

-- NOTE: no FK from channels.assigned_agent_id -> agents.id here, deliberately.
-- This baseline declares `agents.id` as TEXT while src/schema/agents.ts declares
-- it as `uuid(...)`. Until that divergence is resolved a FK cannot be created
-- (PG: "foreign key constraint cannot be implemented"), and inventing one here
-- would encode a guess about which side is right. The column above is what the
-- uniqueness index needs; the FK is tracked separately.

-- ─── 33. agent_configs ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "agent_configs" (
  "id"                 uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"            text    NOT NULL,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "agent_type"         text    NOT NULL,
  "prompt_append"      text,
  "extra_tool_ids"     jsonb   NOT NULL DEFAULT '[]',
  "disabled_tool_ids"  jsonb   NOT NULL DEFAULT '[]',
  "max_steps_override" integer,
  "model_override"     text,
  -- Presets (0390): a row with a preset_key is a named preset of the agent
  -- user_id, pod-wide (workspace_id NULL).
  "preset_key"         text,
  "preset_label"       text,
  "provider_override"  text,
  "skill_slugs"        jsonb   NOT NULL DEFAULT '[]',
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "agent_configs_user_workspace_agent_unique"
    UNIQUE ("user_id", "workspace_id", "agent_type"),
  CONSTRAINT "agent_configs_preset_pod_wide"
    CHECK ("preset_key" IS NULL OR "workspace_id" IS NULL)
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "agent_type" text;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "prompt_append" text;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "extra_tool_ids" jsonb DEFAULT '[]';
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "disabled_tool_ids" jsonb DEFAULT '[]';
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "max_steps_override" integer;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "model_override" text;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "preset_key" text;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "preset_label" text;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "provider_override" text;
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "skill_slugs" jsonb NOT NULL DEFAULT '[]';
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "agent_configs" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "agent_configs_user_id_idx"
  ON "agent_configs" ("user_id");

CREATE INDEX IF NOT EXISTS "agent_configs_workspace_id_idx"
  ON "agent_configs" ("workspace_id");

CREATE INDEX IF NOT EXISTS "agent_configs_agent_type_idx"
  ON "agent_configs" ("agent_type");

CREATE UNIQUE INDEX IF NOT EXISTS "agent_configs_user_preset_unique"
  ON "agent_configs" ("user_id", "preset_key")
  WHERE "preset_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_agent_template
  ON users ((agent_metadata->>'agentTemplate'))
  WHERE user_type = 'agent';

-- ─── 33b. agent_templates (0404) ─────────────────────────────────────────────
-- One row per AI program, installed pod-wide by the catalog kind `agent`.
-- `tool_profile` + `tool_groups`: 0407. The run fields and `tried_hash` /
-- `tried_at`: 0496. `home`: 0512. `official`: 0526.
-- `mark`, `connect`: 0575.

CREATE TABLE IF NOT EXISTS "agent_templates" (
  "id"           uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"         text    NOT NULL,
  "name"         text    NOT NULL,
  "harness"      text    NOT NULL,
  "aliases"      jsonb   NOT NULL DEFAULT '[]',
  "worker"       boolean NOT NULL DEFAULT false,
  "tried"        boolean NOT NULL DEFAULT false,
  "official"     boolean,
  "detect"       jsonb,
  "wake"         jsonb,
  "practices"    jsonb   NOT NULL DEFAULT '{"skills":[]}',
  "tool_profile" text,
  "tool_groups"  jsonb   NOT NULL DEFAULT '[]',
  "mcp"          jsonb,
  "accepts"      jsonb,
  "run"          jsonb,
  "requires"     jsonb,
  "timeout_seconds" integer,
  "launch"       jsonb,
  "reopen"       jsonb,
  "doors"        jsonb,
  "home"         jsonb,
  "mark"         text,
  "install_package" text,
  "connect"      jsonb,
  "tried_hash"   text,
  "tried_at"     timestamp with time zone,
  "metadata"     jsonb   NOT NULL DEFAULT '{}',
  "created_at"   timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"   timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "agent_templates_slug_unique"
  ON "agent_templates" ("slug");
CREATE INDEX IF NOT EXISTS "agent_templates_harness_idx"
  ON "agent_templates" ("harness");
CREATE INDEX IF NOT EXISTS "idx_users_agent_template_slug"
  ON "users" ("agent_template_slug")
  WHERE "agent_template_slug" IS NOT NULL;

-- ─── 34. intelligence_services ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "intelligence_services" (
  "id"                  text    PRIMARY KEY,
  "service_id"          text    NOT NULL UNIQUE,
  "name"                text    NOT NULL,
  "description"         text,
  "version"             text,
  "webhook_url"         text    NOT NULL,
  "mcp_endpoint"        text,
  "api_key"             text    NOT NULL,
  "capabilities"        jsonb   NOT NULL DEFAULT '[]',
  "pricing"             text    DEFAULT 'free',
  "status"              text    NOT NULL DEFAULT 'active',
  "enabled"             boolean NOT NULL DEFAULT true,
  "mcp_approved"        boolean NOT NULL DEFAULT false,
  "metadata"            jsonb   DEFAULT '{}',
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "last_health_check"   timestamp with time zone,
  "last_health_status"  text,
  "is_default"          boolean NOT NULL DEFAULT false
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "is_default" boolean NOT NULL DEFAULT false;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "service_id" text;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "version" text;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "webhook_url" text;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "mcp_endpoint" text;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "api_key" text;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "capabilities" jsonb DEFAULT '[]';
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "pricing" text DEFAULT 'free';
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active';
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "enabled" boolean DEFAULT true;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "mcp_approved" boolean DEFAULT false;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "last_health_check" timestamp with time zone;
ALTER TABLE "intelligence_services" ADD COLUMN IF NOT EXISTS "last_health_status" text;

-- ─── 35. automations + automation_runs + automation_step_runs ────────────────

CREATE TABLE IF NOT EXISTS "automations" (
  "id"              uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by"      text    NOT NULL,
  -- 0442: the agent that authored it (the actor); NULL for a person's own.
  "agent_user_id"   text    REFERENCES "users"("id") ON DELETE SET NULL,
  "name"            text    NOT NULL,
  "description"     text,
  "trigger_type"    text    NOT NULL,
  "trigger_config"  jsonb   NOT NULL DEFAULT '{}',
  "flow_definition" jsonb   NOT NULL DEFAULT '{"nodes":[],"edges":[]}',
  "status"          text    NOT NULL DEFAULT 'draft',
  "error_message"   text,
  "last_run_at"     timestamp with time zone,
  "next_run_at"     timestamp with time zone,
  "run_count"       integer NOT NULL DEFAULT 0,
  "success_count"   integer NOT NULL DEFAULT 0,
  "failure_count"   integer NOT NULL DEFAULT 0,
  "state"           jsonb   NOT NULL DEFAULT '{}',
  "metadata"        jsonb   NOT NULL DEFAULT '{}',
  "created_at"      timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"      timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "trigger_type" text;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "trigger_config" jsonb DEFAULT '{}';
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "flow_definition" jsonb DEFAULT '{"nodes":[],"edges":[]}';
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'draft';
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "error_message" text;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "last_run_at" timestamp with time zone;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "next_run_at" timestamp with time zone;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "run_count" integer DEFAULT 0;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "success_count" integer DEFAULT 0;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "failure_count" integer DEFAULT 0;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "state" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "version" integer NOT NULL DEFAULT 1;  -- 0198 (workflow-definition versioning)
-- 0466: the person who approved this exact definition, and its content hash.
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "approved_by_user_id" text;
ALTER TABLE "automations" ADD COLUMN IF NOT EXISTS "approved_definition_hash" text;

CREATE INDEX IF NOT EXISTS "automations_workspace_id_idx"
  ON "automations" ("workspace_id");

CREATE INDEX IF NOT EXISTS "automations_status_idx"
  ON "automations" ("status");

CREATE INDEX IF NOT EXISTS "automations_trigger_type_idx"
  ON "automations" ("trigger_type");

CREATE INDEX IF NOT EXISTS "automations_next_run_at_idx"
  ON "automations" ("next_run_at");

CREATE INDEX IF NOT EXISTS "automations_created_by_idx"
  ON "automations" ("created_by");

CREATE INDEX IF NOT EXISTS "automations_agent_user_id_idx"
  ON "automations" ("agent_user_id");

-- Name-identity backstop (0230): at-most-one non-archived automation per
-- (workspace | pod-wide, lower(name)). NULL workspace coalesced to sentinel so
-- pod-wide rows participate. Soft-archive of pre-existing name clones (keep
-- most-recently-updated) is only in 0230_automations_workspace_name_unique.sql
-- (baseline assumes clean seed).
CREATE UNIQUE INDEX IF NOT EXISTS "automations_workspace_name_active_uq"
  ON "automations" (
    COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(name)
  )
  WHERE status <> 'archived';

-- 0387: a document's bound refresher unbinds itself when its automation is
-- deleted — mirrors 0387_document_scope_refresher.sql (the columns sit in the
-- documents section; the FK sits here, the first point where "automations"
-- exists). Not at the file's tail: the migration tests of the tail blocks
-- (0376, 0386) run "from their marker to the end" on an empty database.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'documents_refresh_automation_id_fkey'
  ) THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_refresh_automation_id_fkey"
      FOREIGN KEY ("refresh_automation_id") REFERENCES "automations"("id")
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "automation_runs" (
  "id"              uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "automation_id"   uuid  NOT NULL REFERENCES "automations"("id") ON DELETE CASCADE,
  "workspace_id"    uuid  NOT NULL,
  "subject_entity_id" uuid,
  "triggered_by"    text,
  "trigger_payload" jsonb NOT NULL DEFAULT '{}',
  "status"          text  NOT NULL DEFAULT 'running',
  "error_message"   text,
  "steps_completed" integer NOT NULL DEFAULT 0,
  "steps_failed"    integer NOT NULL DEFAULT 0,
  "output_summary"  jsonb,
  "started_at"      timestamp with time zone NOT NULL DEFAULT now(),
  "completed_at"    timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "automation_id" uuid REFERENCES "automations"("id") ON DELETE CASCADE;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "subject_entity_id" uuid;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "triggered_by" text;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "trigger_payload" jsonb DEFAULT '{}';
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'running';
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "error_message" text;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "steps_completed" integer DEFAULT 0;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "steps_failed" integer DEFAULT 0;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "output_summary" jsonb;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "started_at" timestamp with time zone DEFAULT now();
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "completed_at" timestamp with time zone;
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "definition_snapshot" jsonb;  -- 0198 (per-run executed definition)
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "replay_of" uuid;  -- 0198 (replay lineage; soft self-ref)
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "summary_message_id" uuid;  -- 0199 (run-narration summary claim slot; soft ref to messages.id)
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "path_taken" jsonb;  -- 0214 (per-run traversed/pruned edge ids; NULL = unknown)
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "trigger_event_id" uuid;  -- 0256 (the events row that fired this run; NULL = cron/manual/webhook, or no event claimed)
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "ai_dispatch_count" integer NOT NULL DEFAULT 0;  -- 0304 (AI dispatches this run started; summed for the daily AI cap)
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "stop_reason" text;  -- 0361 ('budget' = only budget-stopped children failed; the breakers skip it)

CREATE INDEX IF NOT EXISTS "automation_runs_automation_id_idx"
  ON "automation_runs" ("automation_id");

CREATE INDEX IF NOT EXISTS "automation_runs_status_idx"
  ON "automation_runs" ("status");

CREATE INDEX IF NOT EXISTS "automation_runs_started_at_idx"
  ON "automation_runs" ("started_at");

CREATE INDEX IF NOT EXISTS "automation_runs_subject_entity_id_idx"
  ON "automation_runs" ("subject_entity_id");

-- 0256 — partial (NOT NULL): most runs carry no triggering event row.
CREATE INDEX IF NOT EXISTS "idx_automation_runs_trigger_event_id"
  ON "automation_runs" ("trigger_event_id")
  WHERE "trigger_event_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "automation_step_runs" (
  "id"               uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "run_id"           uuid  NOT NULL REFERENCES "automation_runs"("id") ON DELETE CASCADE,
  "node_id"          text  NOT NULL,
  "command_id"       uuid,
  "status"           text  NOT NULL DEFAULT 'pending',
  "resolved_inputs"  jsonb NOT NULL DEFAULT '{}',
  "output"           jsonb NOT NULL DEFAULT '{}',
  "error_message"    text,
  "started_at"       timestamp with time zone,
  "completed_at"     timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "run_id" uuid REFERENCES "automation_runs"("id") ON DELETE CASCADE;
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "node_id" text;
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "command_id" uuid;
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending';
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "resolved_inputs" jsonb DEFAULT '{}';
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "output" jsonb DEFAULT '{}';
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "error_message" text;
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "started_at" timestamp with time zone;
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "completed_at" timestamp with time zone;
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "tokens_used" integer;  -- 0198 (per-step token attribution)
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "cost_usd" numeric;  -- 0198 (per-step cost attribution)
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "tokens_in" integer;  -- 0224 (IS generation prompt tokens)
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "tokens_out" integer;  -- 0224 (IS generation completion tokens)
ALTER TABLE "automation_step_runs" ADD COLUMN IF NOT EXISTS "finish_reason" text;  -- 0224 (WHY a generation ended — explains an empty output)

CREATE INDEX IF NOT EXISTS "automation_step_runs_run_id_idx"
  ON "automation_step_runs" ("run_id");

-- 0224 — "every step that did not finish cleanly".
CREATE INDEX IF NOT EXISTS "automation_step_runs_finish_reason_idx"
  ON "automation_step_runs" ("finish_reason")
  WHERE "finish_reason" IS NOT NULL AND "finish_reason" <> 'stop';

CREATE TABLE IF NOT EXISTS "automation_claims" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid,
  "namespace" text NOT NULL,
  "claim_key" text NOT NULL,
  "owner_run_id" uuid NOT NULL REFERENCES "automation_runs"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "automation_claims_workspace_namespace_key_uniq"
  ON "automation_claims" (
    COALESCE("workspace_id", '00000000-0000-0000-0000-000000000000'::uuid),
    "namespace", "claim_key"
  );

-- ─── 36. notifications + notification_preferences ────────────────────────────

CREATE TABLE IF NOT EXISTS "notifications" (
  "id"            uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id"  text  NOT NULL,
  "user_id"       text  NOT NULL,
  "type"          text  NOT NULL,
  "category"      text  NOT NULL,
  "priority"      text  NOT NULL DEFAULT 'normal',
  "title"         text  NOT NULL,
  "body"          text  NOT NULL,
  "icon"          text,
  "source_type"   text  NOT NULL,
  "source_id"     text,
  "workspace_url" text,
  "actions"       jsonb DEFAULT '[]',
  "group_key"     text,
  "dedupe_key"    text,
  "status"        text  NOT NULL DEFAULT 'unread',
  "read_at"       timestamp with time zone,
  "expires_at"    timestamp with time zone,
  "snoozed_until" timestamp with time zone,
  "pushed_at"     timestamp with time zone,
  "push_agent_id" text,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "workspace_id" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "type" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "category" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "priority" text DEFAULT 'normal';
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "body" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "icon" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "source_type" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "source_id" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "workspace_url" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "actions" jsonb DEFAULT '[]';
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "group_key" text;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "dedupe_key" text;  -- 0281 (open-row dedupe guard)
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'unread';
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "read_at" timestamp with time zone;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "snoozed_until" timestamp with time zone;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "pushed_at" timestamp with time zone;  -- 0375 (daily push cap)
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "push_agent_id" text;  -- 0402 (an agent's own push limit)
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "notifs_user_workspace_status_idx"
  ON "notifications" ("user_id", "workspace_id", "status", "created_at");

CREATE INDEX IF NOT EXISTS "notifs_group_key_idx"
  ON "notifications" ("group_key", "workspace_id");

CREATE INDEX IF NOT EXISTS "notifs_source_idx"
  ON "notifications" ("source_type", "source_id");

-- Partial index for the frequently-polled unread-count badge (migration 0122).
CREATE INDEX IF NOT EXISTS "notifs_unread_user_workspace_idx"
  ON "notifications" ("user_id", "workspace_id")
  WHERE "status" = 'unread';

-- At most ONE open row per (user, windowed dedupe key) (migration 0281).
CREATE UNIQUE INDEX IF NOT EXISTS "notifs_open_dedupe_key_uq"
  ON "notifications" ("user_id", "dedupe_key")
  WHERE "dedupe_key" IS NOT NULL AND "status" IN ('unread', 'snoozed');

-- Partial index for waking due snoozes / listing snoozed items (migration 0226).
CREATE INDEX IF NOT EXISTS "notifs_snoozed_until_idx"
  ON "notifications" ("user_id", "snoozed_until")
  WHERE "status" = 'snoozed';

-- A person's pushes today, for the daily push cap (migration 0375).
CREATE INDEX IF NOT EXISTS "notifs_user_pushed_idx"
  ON "notifications" ("user_id", "pushed_at")
  WHERE "pushed_at" IS NOT NULL;

-- One agent's pushes today, for its own push limit (migration 0402).
CREATE INDEX IF NOT EXISTS "notifs_user_push_agent_idx"
  ON "notifications" ("user_id", "push_agent_id", "pushed_at")
  WHERE "push_agent_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "notification_preferences" (
  "id"                  uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"             text    NOT NULL,
  "workspace_id"        text    NOT NULL,
  "enabled"             boolean NOT NULL DEFAULT true,
  "quiet_hours_enabled" boolean DEFAULT false,
  "quiet_hours_start"   text    DEFAULT '22:00',
  "quiet_hours_end"     text    DEFAULT '08:00',
  "routing_rules"       jsonb   DEFAULT '{}',
  "sound_enabled"       boolean DEFAULT true,
  "push_prefs"          jsonb   NOT NULL DEFAULT '{}',
  "connection_prefs"    jsonb   NOT NULL DEFAULT '{}',
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"          timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "workspace_id" text;
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "enabled" boolean DEFAULT true;
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "quiet_hours_enabled" boolean DEFAULT false;
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "quiet_hours_start" text DEFAULT '22:00';
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "quiet_hours_end" text DEFAULT '08:00';
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "routing_rules" jsonb DEFAULT '{}';
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "sound_enabled" boolean DEFAULT true;
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "push_prefs" jsonb NOT NULL DEFAULT '{}';
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "connection_prefs" jsonb NOT NULL DEFAULT '{}';
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "notif_prefs_user_workspace_idx"
  ON "notification_preferences" ("user_id", "workspace_id");
-- One pod-wide row per person (0290).
CREATE UNIQUE INDEX IF NOT EXISTS "notif_prefs_user_pod_unique"
  ON "notification_preferences" ("user_id")
  WHERE "workspace_id" IS NULL;

-- ─── 37. api_keys ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "api_keys" (
  "id"                     uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"                text    NOT NULL,
  "key_name"               text    NOT NULL,
  "key_prefix"             text    NOT NULL,
  "key_hash"               text    NOT NULL,
  "key_lookup_hash"        text,
  "key_type"               text    NOT NULL DEFAULT 'hub_inbound',
  "description"            text,
  "hub_id"                 text,
  "scope"                  text[]  NOT NULL DEFAULT '{}',
  "expires_at"             timestamp with time zone,
  "is_active"              boolean NOT NULL DEFAULT true,
  "last_used_at"           timestamp with time zone,
  "usage_count"            bigint  NOT NULL DEFAULT 0,
  "rotated_from_id"        uuid,
  "rotation_scheduled_at"  timestamp with time zone,
  "workspace_id"           uuid,
  "created_at"             timestamp with time zone NOT NULL DEFAULT now(),
  "created_by"             text,
  "revoked_at"             timestamp with time zone,
  "revoked_by"             text,
  "revoked_reason"         text,
  CONSTRAINT "api_keys_key_hash_unique" UNIQUE ("key_hash"),
  CONSTRAINT "api_keys_user_id_check"
    CHECK ("user_id" IS NOT NULL AND LENGTH(TRIM("user_id")) > 0),
  CONSTRAINT "api_keys_key_name_check"
    CHECK (LENGTH(TRIM("key_name")) > 0),
  CONSTRAINT "api_keys_key_prefix_check"
    CHECK ("key_prefix" IN ('synap_hub_live_', 'synap_hub_test_', 'synap_user_'))
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "key_name" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "key_prefix" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "key_hash" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "key_lookup_hash" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "key_type" text DEFAULT 'hub_inbound';
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "hub_id" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "scope" text[] DEFAULT '{}';
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "last_used_at" timestamp with time zone;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "usage_count" bigint DEFAULT 0;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "rotated_from_id" uuid;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "rotation_scheduled_at" timestamp with time zone;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "linked_user_id" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "instance_id" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "instance_label" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "tool_profile" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "tool_groups" text[] NOT NULL DEFAULT '{}';
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "worker_served_at" timestamp with time zone;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "worker_served_version" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "origin" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "oauth_family_id" uuid;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_tool_profile_check'
  ) THEN
    ALTER TABLE "api_keys"
      ADD CONSTRAINT "api_keys_tool_profile_check"
      CHECK ("tool_profile" IS NULL OR "tool_profile" IN ('entry', 'builder'));
  END IF;
END $$;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "revoked_by" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "revoked_reason" text;
CREATE INDEX IF NOT EXISTS "api_keys_key_lookup_hash_idx"
  ON "api_keys" ("key_lookup_hash");

-- ─── 38. provisioning_tokens ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "provisioning_tokens" (
  "id"          uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "token_hash"  text  NOT NULL UNIQUE,
  "used_at"     timestamp with time zone,
  "created_at"  timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "provisioning_tokens" ADD COLUMN IF NOT EXISTS "token_hash" text;
ALTER TABLE "provisioning_tokens" ADD COLUMN IF NOT EXISTS "used_at" timestamp with time zone;
ALTER TABLE "provisioning_tokens" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();


-- ─── 39. secrets vault tables ────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "secrets" (
  "id"                     uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"                text    NOT NULL,
  "workspace_id"           uuid,
  "name"                   text    NOT NULL,
  "type"                   secret_type NOT NULL DEFAULT 'password',
  "url"                    text,
  "category"               text,
  "description"            text,
  "icon_url"               text,
  "encrypted_data"         text    NOT NULL,
  "encryption_version"     integer NOT NULL DEFAULT 1,
  "iv"                     text    NOT NULL,
  "auth_tag"               text    NOT NULL,
  "encryption_mode"        text    NOT NULL DEFAULT 'client',
  "service_id"             text,
  "is_favorite"            boolean NOT NULL DEFAULT false,
  "sort_order"             integer DEFAULT 0,
  "last_accessed_at"       timestamp with time zone,
  "access_count"           integer NOT NULL DEFAULT 0,
  "password_strength"      integer,
  "password_last_changed"  timestamp with time zone,
  "is_compromised"         boolean DEFAULT false,
  "compromised_at"         timestamp with time zone,
  "has_totp"               boolean NOT NULL DEFAULT false,
  "password_fingerprint"   text,
  "is_shared"              boolean NOT NULL DEFAULT false,
  "capability_id"          uuid,
  "account_hint"           text,
  "context_type"           text,
  "context_id"             text,
  "is_default"             boolean NOT NULL DEFAULT false,
  "is_pod_wide"            boolean NOT NULL DEFAULT false,
  "connection_state"       text,
  "auth_fail_count"        integer NOT NULL DEFAULT 0,
  "last_auth_error_at"     timestamp with time zone,
  "granted_scopes"         text[],
  "scopes_source"          text,
  "scopes_read_at"         timestamp with time zone,
  "account_label"          text,
  "account_label_read_at"  timestamp with time zone,
  "auth_method"            text,
  "deleted_at"             timestamp with time zone,
  "deleted_by"             text,
  "created_at"             timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"             timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "type" secret_type DEFAULT 'password';
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "url" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "category" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "icon_url" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "encrypted_data" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "encryption_version" integer DEFAULT 1;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "iv" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "auth_tag" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "encryption_mode" text DEFAULT 'client';
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "service_id" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "is_favorite" boolean DEFAULT false;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "last_accessed_at" timestamp with time zone;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "access_count" integer DEFAULT 0;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "password_strength" integer;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "password_last_changed" timestamp with time zone;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "is_compromised" boolean DEFAULT false;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "compromised_at" timestamp with time zone;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "has_totp" boolean NOT NULL DEFAULT false;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "password_fingerprint" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "is_shared" boolean DEFAULT false;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "deleted_by" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_secrets_user_id"         ON "secrets" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_secrets_workspace_id"    ON "secrets" ("workspace_id");
CREATE INDEX IF NOT EXISTS "idx_secrets_type"            ON "secrets" ("type");
CREATE INDEX IF NOT EXISTS "idx_secrets_category"        ON "secrets" ("category");
CREATE INDEX IF NOT EXISTS "idx_secrets_url"             ON "secrets" ("url");
CREATE INDEX IF NOT EXISTS "idx_secrets_deleted_at"      ON "secrets" ("deleted_at");
CREATE INDEX IF NOT EXISTS "idx_secrets_user_type"       ON "secrets" ("user_id", "type");
CREATE INDEX IF NOT EXISTS "idx_secrets_service_id"      ON "secrets" ("service_id");
CREATE INDEX IF NOT EXISTS "idx_secrets_encryption_mode" ON "secrets" ("encryption_mode");
CREATE INDEX IF NOT EXISTS "idx_secrets_user_service"    ON "secrets" ("user_id", "service_id");
-- Watchtower reused-password partition scan (BF-8, 0177)
CREATE INDEX IF NOT EXISTS "idx_secrets_password_fingerprint" ON "secrets" ("user_id", "password_fingerprint");
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "provider_integration_id" uuid;
CREATE INDEX IF NOT EXISTS "idx_secrets_provider_integration" ON "secrets" ("provider_integration_id");
-- Capability-connection registry (0161)
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "capability_id" uuid;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "account_hint"  text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "context_type"  text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "context_id"    text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "is_default"    boolean NOT NULL DEFAULT false;
-- Pod-wide connection tier (0211): a shared vault key usable by any member without
-- a per-user grant. Default slot is keyed on (capability_id, is_pod_wide, owner):
-- each person has their own default beside the one pod-wide default (0585).
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "is_pod_wide"   boolean NOT NULL DEFAULT false;
-- Connection health mirror (0229): the catalog reads THIS for "connected" (usable),
-- not raw Nango list-existence. Fed by the dispatch errorClass:"auth" classifier.
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "connection_state"   text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "auth_fail_count"    integer NOT NULL DEFAULT 0;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "last_auth_error_at" timestamp with time zone;
-- What a connection may reach (0485): the scopes its provider granted.
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "granted_scopes" text[];
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "scopes_source"  text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "scopes_read_at" timestamp with time zone;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "account_label" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "account_label_read_at" timestamp with time zone;
-- Which way to connect a credential serves (0491).
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "auth_method" text;
CREATE UNIQUE INDEX IF NOT EXISTS "idx_secrets_capability_default" ON "secrets" ("capability_id", "is_pod_wide", (CASE WHEN "is_pod_wide" THEN '' ELSE "user_id" END)) WHERE "is_default" AND "capability_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_secrets_capability" ON "secrets" ("capability_id") WHERE "capability_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_secrets_context" ON "secrets" ("context_type", "context_id");

-- ── capability grants (formerly vault_grants — generalized in 0142) ──────────
-- Records an AI/agent access grant to a grantable capability (secret/tool/skill/
-- command). Catch-up block in the GENERALIZED shape so a fresh pod boots with
-- the polymorphic columns in one shot. Idempotent guards mirror 0124 + 0142.
DO $$ BEGIN
  CREATE TYPE vault_grant_scope AS ENUM ('once', 'session', 'permanent');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE grantable_type AS ENUM ('secret', 'tool', 'skill', 'command');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE grant_exec_mode AS ENUM ('auto', 'propose', 'dry-run');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "vault_grants" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "grantable_type" grantable_type NOT NULL,
  "grantable_id"   text NOT NULL,
  "exec_mode"      grant_exec_mode NOT NULL DEFAULT 'auto',
  "secret_id"      uuid,
  "proposal_id"    uuid,
  "granted_to"     text,
  "workspace_id"   uuid,
  "scope"          vault_grant_scope NOT NULL DEFAULT 'session',
  "expires_at"     timestamp with time zone,
  "max_uses"       integer,
  "use_count"      integer NOT NULL DEFAULT 0,
  "revoked_at"     timestamp with time zone,
  "created_by"     text NOT NULL,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "grantable_type" grantable_type;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "grantable_id" text;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "exec_mode" grant_exec_mode NOT NULL DEFAULT 'auto';
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "secret_id" uuid;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "proposal_id" uuid;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "granted_to" text;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "scope" vault_grant_scope NOT NULL DEFAULT 'session';
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "max_uses" integer;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "use_count" integer NOT NULL DEFAULT 0;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
ALTER TABLE "vault_grants" ADD COLUMN IF NOT EXISTS "created_by" text;

CREATE INDEX IF NOT EXISTS "idx_vault_grants_granted_to"    ON "vault_grants" ("granted_to");
CREATE INDEX IF NOT EXISTS "idx_vault_grants_proposal_id"   ON "vault_grants" ("proposal_id");
CREATE INDEX IF NOT EXISTS "idx_vault_grants_secret_active" ON "vault_grants" ("grantable_type", "grantable_id", "revoked_at");

CREATE TABLE IF NOT EXISTS "secret_tags" (
  "id"         uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "secret_id"  uuid  NOT NULL REFERENCES "secrets"("id") ON DELETE CASCADE,
  "tag"        text  NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "secret_tags_unique" UNIQUE ("secret_id", "tag")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "secret_tags" ADD COLUMN IF NOT EXISTS "secret_id" uuid REFERENCES "secrets"("id") ON DELETE CASCADE;
ALTER TABLE "secret_tags" ADD COLUMN IF NOT EXISTS "tag" text;
ALTER TABLE "secret_tags" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_secret_tags_tag" ON "secret_tags" ("tag");

-- secret_usages — many-to-many "this secret is used by X" join (0173)
CREATE TABLE IF NOT EXISTS "secret_usages" (
  "id"             uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "secret_id"      uuid  NOT NULL REFERENCES "secrets"("id") ON DELETE CASCADE,
  "consumer_type"  text  NOT NULL,
  "consumer_id"    text  NOT NULL,
  "consumer_label" text,
  "workspace_id"   uuid,
  "context_type"   text,
  "context_id"     text,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "secret_usages_unique"
    UNIQUE ("secret_id", "consumer_type", "consumer_id", "context_id")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "secret_id" uuid REFERENCES "secrets"("id") ON DELETE CASCADE;
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "consumer_type" text;
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "consumer_id" text;
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "consumer_label" text;
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "context_type" text;
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "context_id" text;
ALTER TABLE "secret_usages" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_secret_usages_secret_id" ON "secret_usages" ("secret_id");
CREATE INDEX IF NOT EXISTS "idx_secret_usages_consumer"  ON "secret_usages" ("consumer_type", "consumer_id");

CREATE TABLE IF NOT EXISTS "secret_shares" (
  "id"                       uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "secret_id"                uuid  NOT NULL REFERENCES "secrets"("id") ON DELETE CASCADE,
  "shared_with_user_id"      text,
  "shared_with_workspace_id" uuid,
  "permission"               text  NOT NULL DEFAULT 'read',
  "shared_by"                text  NOT NULL,
  "expires_at"               timestamp with time zone,
  "revoked_at"               timestamp with time zone,
  "revoked_by"               text,
  "created_at"               timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "secret_id" uuid REFERENCES "secrets"("id") ON DELETE CASCADE;
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "shared_with_user_id" text;
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "shared_with_workspace_id" uuid;
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "permission" text DEFAULT 'read';
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "shared_by" text;
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "revoked_by" text;
ALTER TABLE "secret_shares" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_secret_shares_secret_id"
  ON "secret_shares" ("secret_id");

CREATE INDEX IF NOT EXISTS "idx_secret_shares_shared_with_user"
  ON "secret_shares" ("shared_with_user_id");

CREATE INDEX IF NOT EXISTS "idx_secret_shares_shared_with_workspace"
  ON "secret_shares" ("shared_with_workspace_id");

CREATE TABLE IF NOT EXISTS "secret_audit_log" (
  "id"          uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "secret_id"   uuid  NOT NULL REFERENCES "secrets"("id") ON DELETE CASCADE,
  "user_id"     text  NOT NULL,
  "action"      text  NOT NULL,
  "ip_address"  text,
  "user_agent"  text,
  "metadata"    jsonb,
  "created_at"  timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "secret_audit_log" ADD COLUMN IF NOT EXISTS "secret_id" uuid REFERENCES "secrets"("id") ON DELETE CASCADE;
ALTER TABLE "secret_audit_log" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "secret_audit_log" ADD COLUMN IF NOT EXISTS "action" text;
ALTER TABLE "secret_audit_log" ADD COLUMN IF NOT EXISTS "ip_address" text;
ALTER TABLE "secret_audit_log" ADD COLUMN IF NOT EXISTS "user_agent" text;
ALTER TABLE "secret_audit_log" ADD COLUMN IF NOT EXISTS "metadata" jsonb;
ALTER TABLE "secret_audit_log" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_secret_audit_log_secret_id"
  ON "secret_audit_log" ("secret_id");

CREATE INDEX IF NOT EXISTS "idx_secret_audit_log_user_id"
  ON "secret_audit_log" ("user_id");

CREATE INDEX IF NOT EXISTS "idx_secret_audit_log_created_at"
  ON "secret_audit_log" ("created_at");

CREATE TABLE IF NOT EXISTS "secret_vault_keys" (
  "id"                      uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"                 text  NOT NULL UNIQUE,
  "salt"                    text  NOT NULL,
  "key_derivation_algorithm" text NOT NULL DEFAULT 'argon2id',
  "key_derivation_params"   jsonb NOT NULL,
  "verification_cipher"     text  NOT NULL,
  "verification_iv"         text  NOT NULL,
  "verification_tag"        text  NOT NULL,
  "recovery_key_hash"       text,
  "recovery_key_created_at" timestamp with time zone,
  "created_at"              timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"              timestamp with time zone NOT NULL DEFAULT now(),
  "last_unlocked_at"        timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "salt" text;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "key_derivation_algorithm" text DEFAULT 'argon2id';
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "key_derivation_params" jsonb;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "verification_cipher" text;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "verification_iv" text;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "verification_tag" text;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "recovery_key_hash" text;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "recovery_key_created_at" timestamp with time zone;
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "secret_vault_keys" ADD COLUMN IF NOT EXISTS "last_unlocked_at" timestamp with time zone;

-- ─── 40. user_preferences ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "user_preferences" (
  "user_id"                           text    PRIMARY KEY,
  "theme"                             text    NOT NULL DEFAULT 'system',
  "custom_theme"                      jsonb,
  "default_templates"                 jsonb,
  "custom_entity_types"               jsonb,
  "entity_metadata_schemas"           jsonb,
  "ui_preferences"                    jsonb   NOT NULL DEFAULT '{}',
  "graph_preferences"                 jsonb   NOT NULL DEFAULT '{}',
  "intelligence_service_preferences"  jsonb   NOT NULL DEFAULT '{}',
  "onboarding_completed"              boolean NOT NULL DEFAULT false,
  "onboarding_step"                   text,
  "home_last_seen_at"                 timestamp with time zone,
  "orchestrator_agent_id"             text,
  "agent_github_push"                 jsonb,
  "agent_code_push"                   jsonb,
  "updated_at"                        timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "theme" text DEFAULT 'system';
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "custom_theme" jsonb;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "default_templates" jsonb;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "custom_entity_types" jsonb;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "entity_metadata_schemas" jsonb;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "ui_preferences" jsonb DEFAULT '{}';
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "graph_preferences" jsonb DEFAULT '{}';
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "intelligence_service_preferences" jsonb DEFAULT '{}';
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "onboarding_completed" boolean DEFAULT false;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "onboarding_step" text;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "home_last_seen_at" timestamp with time zone;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "orchestrator_agent_id" text;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "agent_github_push" jsonb;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "agent_code_push" jsonb;
ALTER TABLE "user_preferences" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

-- ─── 41. user_entity_state ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "user_entity_state" (
  "user_id"       text         NOT NULL,
  "item_id"       uuid         NOT NULL,
  "item_type"     varchar(20)  NOT NULL,
  "starred"       boolean      DEFAULT false,
  "pinned"        boolean      DEFAULT false,
  "last_viewed_at" timestamp with time zone,
  "view_count"    integer      DEFAULT 0,
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"    timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "item_id", "item_type")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "item_id" uuid;
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "item_type" varchar(20);
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "starred" boolean DEFAULT false;
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "pinned" boolean DEFAULT false;
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "last_viewed_at" timestamp with time zone;
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "view_count" integer DEFAULT 0;
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "user_entity_state" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_user_state_starred"
  ON "user_entity_state" ("user_id", "starred");

CREATE INDEX IF NOT EXISTS "idx_user_state_pinned"
  ON "user_entity_state" ("user_id", "pinned");

CREATE INDEX IF NOT EXISTS "idx_user_state_viewed"
  ON "user_entity_state" ("user_id", "last_viewed_at");

-- ─── 42. admin_invitations ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "admin_invitations" (
  "id"              uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "email"           text  NOT NULL,
  "token_hash"      text  NOT NULL UNIQUE,
  "expires_at"      timestamp with time zone NOT NULL,
  "used_at"         timestamp with time zone,
  "backend_domain"  text  NOT NULL,
  "created_at"      timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "admin_invitations" ADD COLUMN IF NOT EXISTS "email" text;
ALTER TABLE "admin_invitations" ADD COLUMN IF NOT EXISTS "token_hash" text;
ALTER TABLE "admin_invitations" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "admin_invitations" ADD COLUMN IF NOT EXISTS "used_at" timestamp with time zone;
ALTER TABLE "admin_invitations" ADD COLUMN IF NOT EXISTS "backend_domain" text;
ALTER TABLE "admin_invitations" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "idx_admin_invitations_email"
  ON "admin_invitations" ("email");


-- ─── 43. enrichments (entity_enrichments, entity_relationships, reasoning_traces) ──

CREATE TABLE IF NOT EXISTS "entity_enrichments" (
  "id"               uuid      PRIMARY KEY DEFAULT gen_random_uuid(),
  "entity_id"        uuid      NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "enrichment_type"  text      NOT NULL,
  "source_event_id"  uuid      NOT NULL,
  "agent_id"         text      NOT NULL,
  "confidence"       decimal(3, 2) NOT NULL,
  "data"             jsonb     NOT NULL,
  "user_id"          text      NOT NULL,
  "created_at"       timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "enrichment_type" text;
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "source_event_id" uuid;
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "agent_id" text;
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "confidence" decimal(3, 2);
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "data" jsonb;
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "entity_enrichments" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "entity_enrichments_entity_id_idx"
  ON "entity_enrichments" ("entity_id");

CREATE INDEX IF NOT EXISTS "entity_enrichments_user_id_idx"
  ON "entity_enrichments" ("user_id");

CREATE INDEX IF NOT EXISTS "entity_enrichments_type_idx"
  ON "entity_enrichments" ("enrichment_type");

CREATE INDEX IF NOT EXISTS "entity_enrichments_entity_user_idx"
  ON "entity_enrichments" ("entity_id", "user_id");

CREATE TABLE IF NOT EXISTS "entity_relationships" (
  "id"                uuid      PRIMARY KEY DEFAULT gen_random_uuid(),
  "source_entity_id"  uuid      NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "target_entity_id"  uuid      NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "relationship_type" text      NOT NULL,
  "source_event_id"   uuid      NOT NULL,
  "agent_id"          text      NOT NULL,
  "confidence"        decimal(3, 2) NOT NULL,
  "context"           text,
  "user_id"           text      NOT NULL,
  "created_at"        timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "entity_relationships_unique" UNIQUE (
    "source_entity_id", "target_entity_id", "relationship_type"
  )
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "source_entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "target_entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "relationship_type" text;
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "source_event_id" uuid;
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "agent_id" text;
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "confidence" decimal(3, 2);
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "context" text;
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "entity_relationships" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "entity_relationships_source_idx"
  ON "entity_relationships" ("source_entity_id");

CREATE INDEX IF NOT EXISTS "entity_relationships_target_idx"
  ON "entity_relationships" ("target_entity_id");

CREATE INDEX IF NOT EXISTS "entity_relationships_user_id_idx"
  ON "entity_relationships" ("user_id");

CREATE TABLE IF NOT EXISTS "reasoning_traces" (
  "id"              uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "subject_type"    text  NOT NULL,
  "subject_id"      uuid  NOT NULL,
  "source_event_id" uuid  NOT NULL,
  "agent_id"        text  NOT NULL,
  "steps"           jsonb NOT NULL,
  "outcome"         jsonb NOT NULL,
  "metrics"         jsonb,
  "user_id"         text  NOT NULL,
  "created_at"      timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "subject_type" text;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "subject_id" uuid;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "source_event_id" uuid;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "agent_id" text;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "steps" jsonb;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "outcome" jsonb;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "metrics" jsonb;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "reasoning_traces" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "reasoning_traces_subject_idx"
  ON "reasoning_traces" ("subject_type", "subject_id");

CREATE INDEX IF NOT EXISTS "reasoning_traces_user_id_idx"
  ON "reasoning_traces" ("user_id");

CREATE INDEX IF NOT EXISTS "reasoning_traces_agent_idx"
  ON "reasoning_traces" ("agent_id");

-- ─── 44. (retired) background_tasks ──────────────────────────────────────────
-- Background-task scheduling is now expressed via playbooks + cron-automations
-- (unified work + trigger SSoT). The table is dropped by migration 0141;
-- intentionally no CREATE here.

-- ─── 45. widget_definitions ──────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "widget_definitions" (
  "id"               uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "type_key"         text    NOT NULL,
  "workspace_id"     uuid    REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "name"             text    NOT NULL,
  "description"      text,
  "icon"             text,
  "category"         text,
  "renderer_type"    text    NOT NULL DEFAULT 'builtin',
  "renderer_source"  text,
  "source"           text,
  "bundle_source"    text,
  "config_schema"    jsonb   NOT NULL DEFAULT '{}',
  "default_config"   jsonb   DEFAULT '{}',
  "default_size"     jsonb   NOT NULL DEFAULT '{"w":6,"h":4}',
  "min_size"         jsonb,
  "is_active"        boolean NOT NULL DEFAULT true,
  "version"          text    DEFAULT '1.0.0',
  "created_at"       timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"       timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "type_key" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "icon" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "category" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "renderer_type" text DEFAULT 'builtin';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "renderer_source" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "source" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "bundle_source" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "config_schema" jsonb DEFAULT '{}';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "default_config" jsonb DEFAULT '{}';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "default_size" jsonb DEFAULT '{"w":6,"h":4}';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "min_size" jsonb;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "version" text DEFAULT '1.0.0';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "deps" jsonb DEFAULT '{}';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "trust_level" text NOT NULL DEFAULT 'generated';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "role" text NOT NULL DEFAULT 'widget';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "content_kind" text NOT NULL DEFAULT 'widget';
-- Declared view-type affinity when this cell acts as a VIEW RENDERER (0221).
-- NULL = declares none → the view falls through to the first-party adapter.
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "view_renderer_view_types" jsonb;
-- Declared frame egress allowlist for a package-borne cell (0249). NULL = the
-- frame reaches no external origin at all; the CSP composer adds these origins
-- to connect-src / img-src and to nothing else.
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "external_hosts" jsonb;
-- sha256 of the cell's content as stored (mechanism, source, deps, egress),
-- written by defineCell (0396). NULL = written before fingerprints, or synced.
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "content_sha256" text;
-- Declared reads / writes of a cell type's frame (0456). NULL = declares
-- nothing: the frame read door answers every ceiling read, logged undeclared.
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "reads" jsonb;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "writes" jsonb;
-- One cell type registry (0457): lifecycle status (draft | proposed | active |
-- retired, backfilled from is_active), markdown fallback, placements and the
-- anchor kinds it may be attached to. NULL = no narrowing.
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "status" text NOT NULL DEFAULT 'active';
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "fallback" text;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "placements" jsonb;
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "anchor_kinds" jsonb;
-- The kept version the row holds now (0480): widget_definition_versions.version.
-- NULL = none describes it (a row replicated from another pod).
ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "live_version" integer;

CREATE UNIQUE INDEX IF NOT EXISTS "widget_def_type_key_workspace_uniq"
  ON "widget_definitions" ("type_key", "workspace_id");

-- widget_definition_versions (0480): every kept version of a cell definition.
-- Append-only, written by defineCell in the transaction of the write it
-- records. No foreign key (a kept version outlives the row, as for playbooks).
CREATE TABLE IF NOT EXISTS "widget_definition_versions" (
  "widget_definition_id" uuid        NOT NULL,
  "version"              integer     NOT NULL,
  "definition"           jsonb       NOT NULL,
  "content_sha256"       text,
  "created_by"           text,
  "proposal_id"          uuid,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("widget_definition_id", "version")
);

-- Draft versions (0482): a draft is kept beside the live one and never moves
-- the pointer; a version made live from a draft names it.
ALTER TABLE "widget_definition_versions" ADD COLUMN IF NOT EXISTS "draft" boolean NOT NULL DEFAULT false;
ALTER TABLE "widget_definition_versions" ADD COLUMN IF NOT EXISTS "approved_from" integer;

-- frame_read_log (0456): one row per read a framed surface asked the frame
-- read door for, answered or refused. No foreign key (an append log).
CREATE TABLE IF NOT EXISTS "frame_read_log" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"      text NOT NULL,
  "workspace_id" uuid,
  "surface_kind" text NOT NULL,
  "surface_key"  text NOT NULL,
  "op"           text NOT NULL,
  "params_hash"  text NOT NULL,
  "allowed"      boolean NOT NULL,
  "declared"     boolean NOT NULL,
  "at"           timestamp with time zone NOT NULL DEFAULT now(),
  -- 0473: the project lens and how many of its spaces the read ran in.
  "project_id"   uuid,
  "spaces_read"  integer,
  -- 0513: the frame load the read belongs to, and its depth in that load.
  "load_id"      text,
  "depth"        smallint
);
CREATE INDEX IF NOT EXISTS "frame_read_log_surface_idx"
  ON "frame_read_log" ("surface_kind", "surface_key", "at");
CREATE INDEX IF NOT EXISTS "frame_read_log_user_idx"
  ON "frame_read_log" ("user_id", "at");
-- 0458: the retention deletes by age alone.
CREATE INDEX IF NOT EXISTS "frame_read_log_at_idx"
  ON "frame_read_log" ("at");

-- frame_drafts (0463): who owns a draft id the frame read door answered for.
CREATE TABLE IF NOT EXISTS "frame_drafts" (
  "draft_id"   text PRIMARY KEY,
  "user_id"    text NOT NULL,
  "claimed_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "widget_def_workspace_id_idx"
  ON "widget_definitions" ("workspace_id");

CREATE INDEX IF NOT EXISTS "widget_def_is_active_idx"
  ON "widget_definitions" ("is_active");

-- ─── 46. mcp_servers ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "mcp_servers" (
  "id"            uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "slug"          text    NOT NULL,
  "name"          text    NOT NULL,
  "description"   text,
  "transport"     text    NOT NULL,
  "command"       text,
  "args"          jsonb   NOT NULL DEFAULT '[]',
  "url"           text,
  "env"           jsonb   NOT NULL DEFAULT '{}',
  "auth"          jsonb,
  "tool_policy"   jsonb,
  "enabled"       boolean NOT NULL DEFAULT true,
  "approved"      boolean NOT NULL DEFAULT false,
  "status"        text    NOT NULL DEFAULT 'unknown',
  "last_ping_at"  timestamp with time zone,
  "error_message" text,
  "metadata"      jsonb   NOT NULL DEFAULT '{}',
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"    timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_servers_workspace_slug_unique" UNIQUE ("workspace_id", "slug")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "slug" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "transport" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "command" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "args" jsonb DEFAULT '[]';
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "url" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "env" jsonb DEFAULT '{}';
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "auth" jsonb;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "tool_policy" jsonb;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "enabled" boolean DEFAULT true;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "approved" boolean DEFAULT false;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'unknown';
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "last_ping_at" timestamp with time zone;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "error_message" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}';
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "mcp_servers_workspace_id_idx"
  ON "mcp_servers" ("workspace_id");

CREATE INDEX IF NOT EXISTS "mcp_servers_status_idx"
  ON "mcp_servers" ("status");

-- ─── 47. resource_shares ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "resource_shares" (
  "id"              uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "resource_type"   text    NOT NULL,
  "resource_id"     uuid    NOT NULL,
  "visibility"      text    NOT NULL DEFAULT 'private',
  "public_token"    text,
  "token_hash"      text,
  "password_hash"   text,
  "access"          text    DEFAULT 'anyone_with_link',
  "revoked_at"      timestamp with time zone,
  "invited_users"   text[]  DEFAULT '{}',
  "permissions"     jsonb   DEFAULT '{"read":true}',
  "expires_at"      timestamp with time zone,
  "created_by"      text    NOT NULL,
  "created_at"      timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"      timestamp with time zone NOT NULL DEFAULT now(),
  "view_count"      integer DEFAULT 0,
  "last_accessed_at" timestamp with time zone
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "resource_type" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "resource_id" uuid;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'private';
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "public_token" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "token_hash" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "password_hash" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "access" text DEFAULT 'anyone_with_link';
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "invited_users" text[] DEFAULT '{}';
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "permissions" jsonb DEFAULT '{"read":true}';
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "view_count" integer DEFAULT 0;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "last_accessed_at" timestamp with time zone;
-- 0276 exposure substrate columns. No FK / CHECK / NOT NULL / trigger here
-- (`projects` is created by 0151): 0276 adds them on fresh databases too, since
-- it runs after this file.
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "audience" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "anchor_project_id" uuid;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "state" text DEFAULT 'draft';
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "published_at" timestamp with time zone;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "published_by" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "published_document_version_id" uuid;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "published_properties" jsonb;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "token_prefix" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "revoked_by" text;
-- 0336 site collections columns. No FK / CHECK / index / trigger here: 0336
-- adds them on fresh databases too, since it runs after this file.
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "site_share_id" uuid;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "site_config" jsonb;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "public_id" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "public_slug" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "published_collection" text;
-- 0588 person page shares. No CHECK / index / trigger here: 0588 adds them on
-- fresh databases too, since it runs after this file.
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "grantee_user_id" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "grantee_email" text;
-- 0613 a public link kept, encrypted (its trigger is in 0613).
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "token_encrypted" text;

-- ─── 48. sync tables (sync_peers, sync_state, sync_conflicts) ────────────────

CREATE TABLE IF NOT EXISTS "sync_peers" (
  "id"            uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "peer_pod_url"  text    NOT NULL,
  "direction"     text    NOT NULL,
  "enabled"       boolean NOT NULL DEFAULT true,
  "label"         text,
  "auth_token"    text,
  "workspace_ids" text[],
  "created_at"    timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"    timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "peer_pod_url" text;
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "direction" text;
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "enabled" boolean DEFAULT true;
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "label" text;
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "auth_token" text;
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "workspace_ids" text[];
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "local_role" text DEFAULT 'unset';
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "sync_peers" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE TABLE IF NOT EXISTS "sync_state" (
  "id"                    uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "sync_peer_id"          uuid  NOT NULL REFERENCES "sync_peers"("id") ON DELETE CASCADE,
  "last_cursor"           timestamp with time zone,
  "last_push_cursor"      timestamp with time zone,
  "last_pull_cursor"      timestamp with time zone,
  "last_sync_at"          timestamp with time zone,
  "status"                text  NOT NULL DEFAULT 'idle',
  "error_count"           integer NOT NULL DEFAULT 0,
  "last_error"            text,
  "events_processed"      integer NOT NULL DEFAULT 0,
  "supplementary_cursors" jsonb NOT NULL DEFAULT '{}',
  "created_at"            timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"            timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "sync_peer_id" uuid REFERENCES "sync_peers"("id") ON DELETE CASCADE;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "last_cursor" timestamp with time zone;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "last_push_cursor" timestamp with time zone;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "last_pull_cursor" timestamp with time zone;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "last_sync_at" timestamp with time zone;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'idle';
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "error_count" integer DEFAULT 0;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "last_error" text;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "events_processed" integer DEFAULT 0;
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "supplementary_cursors" jsonb DEFAULT '{}';
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "sync_state" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE TABLE IF NOT EXISTS "sync_conflicts" (
  "id"                uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  "sync_peer_id"      uuid  REFERENCES "sync_peers"("id") ON DELETE SET NULL,
  "subject_type"      text  NOT NULL,
  "subject_id"        text  NOT NULL,
  "local_timestamp"   timestamp with time zone,
  "remote_timestamp"  timestamp with time zone,
  "resolution"        text  NOT NULL,
  "event_data"        jsonb,
  "created_at"        timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "sync_peer_id" uuid REFERENCES "sync_peers"("id") ON DELETE SET NULL;
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "subject_type" text;
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "subject_id" text;
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "local_timestamp" timestamp with time zone;
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "remote_timestamp" timestamp with time zone;
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "resolution" text;
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "event_data" jsonb;
ALTER TABLE "sync_conflicts" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

-- ─── 49. sync_generation ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "sync_generation" (
  "id"                     text    PRIMARY KEY DEFAULT 'current',
  "generation"             bigint  NOT NULL DEFAULT 0,
  "role"                   text    NOT NULL DEFAULT 'primary'
    CHECK ("role" IN ('primary', 'replica', 'standalone', 'readonly')),
  "promoted_at"            timestamp with time zone,
  "promoted_from"          text,
  "last_peer_generation"   bigint  DEFAULT 0,
  "last_peer_contact"      timestamp with time zone,
  "split_brain_detected"   boolean NOT NULL DEFAULT false,
  "split_brain_detected_at" timestamp with time zone,
  "split_brain_local_gen"  bigint,
  "split_brain_remote_gen" bigint,
  "created_at"             timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"             timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "generation" bigint DEFAULT 0;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "role" text DEFAULT 'primary';
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "promoted_at" timestamp with time zone;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "promoted_from" text;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "last_peer_generation" bigint DEFAULT 0;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "last_peer_contact" timestamp with time zone;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "split_brain_detected" boolean DEFAULT false;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "split_brain_detected_at" timestamp with time zone;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "split_brain_local_gen" bigint;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "split_brain_remote_gen" bigint;
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "sync_generation" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

INSERT INTO "sync_generation" ("id", "generation", "role")
VALUES ('current', 0, 'primary')
ON CONFLICT ("id") DO NOTHING;

-- ─── 50. signals (subscriptions, classifications, fetch_history, auto_links) ──

CREATE TABLE IF NOT EXISTS "signal_subscriptions" (
  "id"                      uuid      NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  "user_id"                 text      NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "topic"                   text      NOT NULL,
  "source_platform"         text,
  "source_route"            text,
  "is_active"               boolean   NOT NULL DEFAULT true,
  "confidence"              numeric(3, 2) NOT NULL DEFAULT 0.50,
  "notification_preference" text      NOT NULL DEFAULT 'none',
  "created_at"              timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"              timestamp with time zone NOT NULL DEFAULT now(),
  "last_fetched_at"         timestamp with time zone,
  PRIMARY KEY ("user_id", "workspace_id", "topic", "source_platform", "source_route")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "user_id" text REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "topic" text;
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "source_platform" text;
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "source_route" text;
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true;
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "confidence" numeric(3, 2) DEFAULT 0.50;
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "notification_preference" text DEFAULT 'none';
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
ALTER TABLE "signal_subscriptions" ADD COLUMN IF NOT EXISTS "last_fetched_at" timestamp with time zone;

-- Drop the surrogate PK and re-add composite (Drizzle uses array primaryKey)
-- The table is created with composite PK above; drop generated UUID PK if exists
-- (The composite primary key above supersedes the uuid "id" column — keep id for FK compat)

CREATE INDEX IF NOT EXISTS "signal_subscriptions_user_workspace_idx"
  ON "signal_subscriptions" ("user_id", "workspace_id")
  WHERE "is_active" = true;

CREATE INDEX IF NOT EXISTS "signal_subscriptions_topic_idx"
  ON "signal_subscriptions" ("topic")
  WHERE "is_active" = true;

CREATE TABLE IF NOT EXISTS "signal_classifications" (
  "id"               uuid      PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"          text      NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "topic"            text      NOT NULL,
  "confidence"       numeric(3, 2) NOT NULL DEFAULT 0.00,
  "source_type"      text      NOT NULL,
  "source_entity_id" uuid,
  "source_signal_id" uuid      REFERENCES "entities"("id") ON DELETE SET NULL,
  "occurrence_count" integer   NOT NULL DEFAULT 1,
  "total_weight"     numeric(6, 3) NOT NULL DEFAULT 1.000,
  "first_seen_at"    timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "decay_rate"       numeric(3, 2) NOT NULL DEFAULT 0.95,
  "last_decay_at"    timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "user_id" text REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "topic" text;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "confidence" numeric(3, 2) DEFAULT 0.00;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "source_type" text;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "source_entity_id" uuid;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "source_signal_id" uuid REFERENCES "entities"("id") ON DELETE SET NULL;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "occurrence_count" integer DEFAULT 1;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "total_weight" numeric(6, 3) DEFAULT 1.000;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "first_seen_at" timestamp with time zone DEFAULT now();
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "last_seen_at" timestamp with time zone DEFAULT now();
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "decay_rate" numeric(3, 2) DEFAULT 0.95;
ALTER TABLE "signal_classifications" ADD COLUMN IF NOT EXISTS "last_decay_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "signal_classifications_confidence_idx"
  ON "signal_classifications" ("confidence" DESC)
  WHERE "confidence" > 0.1;

CREATE INDEX IF NOT EXISTS "signal_classifications_recency_idx"
  ON "signal_classifications" ("last_seen_at" DESC);

CREATE TABLE IF NOT EXISTS "signal_fetch_history" (
  "id"                  uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"             text    NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "source_route"        text    NOT NULL,
  "source_platform"     text    NOT NULL,
  "fetch_type"          text    NOT NULL,
  "item_count"          integer NOT NULL DEFAULT 0,
  "error_count"         integer NOT NULL DEFAULT 0,
  "cache_hit"           boolean NOT NULL DEFAULT false,
  "duration_ms"         integer NOT NULL,
  "response_size_bytes" integer,
  "fetched_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "user_agent"          text,
  "client_ip"           text
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "user_id" text REFERENCES "users"("id") ON DELETE CASCADE;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "source_route" text;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "source_platform" text;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "fetch_type" text;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "item_count" integer DEFAULT 0;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "error_count" integer DEFAULT 0;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "cache_hit" boolean DEFAULT false;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "duration_ms" integer;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "response_size_bytes" integer;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "fetched_at" timestamp with time zone DEFAULT now();
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "user_agent" text;
ALTER TABLE "signal_fetch_history" ADD COLUMN IF NOT EXISTS "client_ip" text;

CREATE INDEX IF NOT EXISTS "signal_fetch_history_user_time_idx"
  ON "signal_fetch_history" ("user_id", "fetched_at" DESC);

CREATE INDEX IF NOT EXISTS "signal_fetch_history_platform_idx"
  ON "signal_fetch_history" ("source_platform", "fetched_at" DESC);

CREATE TABLE IF NOT EXISTS "signal_auto_links" (
  "id"                uuid      NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  "signal_entity_id"  uuid      NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "linked_entity_id"  uuid      NOT NULL REFERENCES "entities"("id") ON DELETE CASCADE,
  "link_type"         text      NOT NULL,
  "link_strength"     numeric(3, 2) NOT NULL DEFAULT 0.50,
  "link_context"      text,
  "source"            text      NOT NULL,
  "source_model"      text,
  "created_at"        timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"        timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("signal_entity_id", "linked_entity_id", "link_type")
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "signal_entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "linked_entity_id" uuid REFERENCES "entities"("id") ON DELETE CASCADE;
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "link_type" text;
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "link_strength" numeric(3, 2) DEFAULT 0.50;
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "link_context" text;
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "source" text;
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "source_model" text;
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "signal_auto_links" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();

CREATE INDEX IF NOT EXISTS "signal_auto_links_signal_idx"
  ON "signal_auto_links" ("signal_entity_id");

CREATE INDEX IF NOT EXISTS "signal_auto_links_linked_idx"
  ON "signal_auto_links" ("linked_entity_id");

CREATE INDEX IF NOT EXISTS "signal_auto_links_strength_idx"
  ON "signal_auto_links" ("link_strength" DESC);

-- ─── 51. webhook_subscriptions + webhook_deliveries ──────────────────────────

CREATE TABLE IF NOT EXISTS "webhook_subscriptions" (
  "id"                uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"           text    NOT NULL,
  "name"              text    NOT NULL,
  "url"               text,
  "event_types"       text[]  NOT NULL,
  "secret"            text,
  "secret_ref"        text,
  "active"            boolean NOT NULL DEFAULT true,
  "retry_config"      jsonb   DEFAULT '{"maxRetries":3}',
  "created_at"        timestamp with time zone NOT NULL DEFAULT now(),
  "last_triggered_at" timestamp with time zone,
  "direction"         text    NOT NULL DEFAULT 'outbound',
  "workspace_id"      uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  "api_key_id"        uuid REFERENCES "api_keys"("id") ON DELETE CASCADE,
  "service"           text
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "url" text;
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "event_types" text[];
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "secret" text;
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "active" boolean DEFAULT true;
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "retry_config" jsonb DEFAULT '{"maxRetries":3}';
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "last_triggered_at" timestamp with time zone;
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES workspaces(id) ON DELETE CASCADE;
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "api_key_id" uuid REFERENCES "api_keys"("id") ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS "webhook_subscriptions_api_key_id_idx"
  ON "webhook_subscriptions" ("api_key_id");
-- 0362: inbound sources (no url, never delivered to), one per (space, name).
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "direction" text NOT NULL DEFAULT 'outbound';
ALTER TABLE "webhook_subscriptions" ALTER COLUMN "url" DROP NOT NULL;
DO $$ BEGIN
  ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_direction_check"
    CHECK ("direction" IN ('outbound', 'inbound') AND ("direction" = 'inbound' OR "url" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_subscriptions_inbound_name_uq"
  ON "webhook_subscriptions" ("workspace_id", lower("name"))
  WHERE "direction" = 'inbound';
-- 0562: an inbound source's secret lives in its owner's vault (`secret_ref`).
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "secret_ref" text;
-- 0577: an inbound source that belongs to a service (`github`).
ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "service" text;
ALTER TABLE "webhook_subscriptions" ALTER COLUMN "secret" DROP NOT NULL;
DO $$ BEGIN
  ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_secret_check"
    CHECK ("secret" IS NOT NULL OR ("direction" = 'inbound' AND "secret_ref" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
  "id"               uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "subscription_id"  uuid    NOT NULL REFERENCES "webhook_subscriptions"("id") ON DELETE CASCADE,
  "event_id"         uuid    NOT NULL,
  "status"           text    NOT NULL,
  "response_status"  integer,
  "attempt"          integer NOT NULL DEFAULT 1,
  "delivered_at"     timestamp with time zone,
  "created_at"       timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "subscription_id" uuid REFERENCES "webhook_subscriptions"("id") ON DELETE CASCADE;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "event_id" uuid;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "response_status" integer;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "attempt" integer DEFAULT 1;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "delivered_at" timestamp with time zone;
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();

-- Reactions projection: webhook delivery fan-out lookup by event_id (migration 0033).
CREATE INDEX IF NOT EXISTS "webhook_deliveries_event_id_idx"
  ON "webhook_deliveries" ("event_id");

-- ─── Additional performance indexes (migration 0055) ─────────────────────────

CREATE INDEX IF NOT EXISTS "relations_source_workspace_idx"
  ON "relations" ("source_entity_id", "workspace_id");

CREATE INDEX IF NOT EXISTS "relations_target_workspace_idx"
  ON "relations" ("target_entity_id", "workspace_id");

CREATE INDEX IF NOT EXISTS "relations_workspace_type_idx"
  ON "relations" ("workspace_id", "type");

-- Feed channels index (migration 0102)
CREATE INDEX IF NOT EXISTS "channels_feed_scope_user_idx"
  ON "channels" ("user_id", "channel_type", "feed_scope")
  WHERE "channel_type" = 'feed';

-- ─── Per-external-user sub-token mappings (migration 0018) ──────────────────
--
-- Mirrors 0018_per_user_sub_tokens.sql so a fresh pod created from this
-- baseline carries the new table even before the dated migration runs.
-- See that file for the full contract.

ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "parent_key_id" uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'api_keys_parent_key_id_fkey'
  ) THEN
    ALTER TABLE "api_keys"
      ADD CONSTRAINT "api_keys_parent_key_id_fkey"
      FOREIGN KEY ("parent_key_id") REFERENCES "api_keys"("id") ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "api_keys_parent_key_id_idx"
  ON "api_keys" ("parent_key_id")
  WHERE "parent_key_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "api_key_external_users" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "parent_api_key_id"   uuid NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
  "external_user_id"    text NOT NULL,
  "synap_user_id"       text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "child_api_key_id"    uuid REFERENCES "api_keys"("id") ON DELETE SET NULL,
  "metadata"            jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at"          timestamp with time zone NOT NULL DEFAULT now(),
  "last_used_at"        timestamp with time zone,
  CONSTRAINT "api_key_external_users_unique" UNIQUE ("parent_api_key_id", "external_user_id")
);
ALTER TABLE "api_key_external_users" ADD COLUMN IF NOT EXISTS "parent_api_key_id" uuid;
ALTER TABLE "api_key_external_users" ADD COLUMN IF NOT EXISTS "external_user_id" text;
ALTER TABLE "api_key_external_users" ADD COLUMN IF NOT EXISTS "synap_user_id" text;
ALTER TABLE "api_key_external_users" ADD COLUMN IF NOT EXISTS "child_api_key_id" uuid;
ALTER TABLE "api_key_external_users" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}'::jsonb;
ALTER TABLE "api_key_external_users" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "api_key_external_users" ADD COLUMN IF NOT EXISTS "last_used_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "api_key_external_users_parent_idx"
  ON "api_key_external_users" ("parent_api_key_id");

CREATE INDEX IF NOT EXISTS "api_key_external_users_synap_user_idx"
  ON "api_key_external_users" ("synap_user_id");

-- ─── Realtime observer scope (migration 0019) ───────────────────────────────
--
-- Mirrors 0019_realtime_observe_scope.sql. The Eve dashboard's Socket.IO
-- handshake authenticates with an API key carrying the `realtime:observe`
-- scope. No DDL is strictly required (key_type and scope are unconstrained
-- text) — the comment + partial index live here for a fresh-pod boot.

COMMENT ON COLUMN "api_keys"."key_type" IS
  'Categorical purpose label: hub_inbound | user_pat | system | service. '
  '''service'' is for service-account keys (e.g. the Eve realtime observer).';

CREATE INDEX IF NOT EXISTS "api_keys_realtime_observe_idx"
  ON "api_keys" ("key_prefix")
  WHERE "is_active" = true
    AND 'realtime:observe' = ANY("scope");

-- workspace-scoped API keys (migration 0020_api_keys_workspace_scope.sql)
CREATE INDEX IF NOT EXISTS "api_keys_workspace_id_idx"
  ON "api_keys" ("workspace_id")
  WHERE "workspace_id" IS NOT NULL;

-- ─── Pod settings singleton (migration 0020) ─────────────────────────────────
--
-- Mirrors 0020_pod_settings.sql. Pod-wide defaults that workspaces inherit
-- when their own settings.* slot is unset (intelligence model tiers,
-- proactive AI defaults).

CREATE TABLE IF NOT EXISTS "pod_settings" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "settings"   jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
ALTER TABLE "pod_settings" ADD COLUMN IF NOT EXISTS "settings"   jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "pod_settings" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone NOT NULL DEFAULT now();
ALTER TABLE "pod_settings" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone NOT NULL DEFAULT now();

-- ─── messaging_accounts ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS messaging_accounts (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL,
  external_id  TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'connected',
  -- 0216_messaging_accounts_workspace_id.sql: pins a connected account to a
  -- workspace. Nullable — legacy rows and contextless `account.created` syncs
  -- stay NULL and keep the webhook's owner-first fallback.
  workspace_id TEXT,
  metadata     JSONB NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Idempotent guard for pods whose table predates the 0216 pin.
ALTER TABLE messaging_accounts ADD COLUMN IF NOT EXISTS workspace_id TEXT;

CREATE INDEX IF NOT EXISTS idx_messaging_accounts_user_id
  ON messaging_accounts(user_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messaging_accounts_user_provider_external
  ON messaging_accounts(user_id, provider, external_id);

-- ─── _migrations tracking table ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "_migrations" (
  "id"         serial      PRIMARY KEY,
  "filename"   text        NOT NULL UNIQUE,
  "applied_at" timestamp with time zone NOT NULL DEFAULT now()
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "_migrations" ADD COLUMN IF NOT EXISTS "filename" text;
ALTER TABLE "_migrations" ADD COLUMN IF NOT EXISTS "applied_at" timestamp with time zone DEFAULT now();

-- ─── _conversions ledger (0175) ──────────────────────────────────────────────
-- Mirrors _migrations' role for DATA ops. One row per applied conversion op
-- (see packages/database/src/conversions/). See 0175_conversions_ledger.sql.
CREATE TABLE IF NOT EXISTS "_conversions" (
  "id"         serial      PRIMARY KEY,
  "op_key"     text        NOT NULL UNIQUE,
  "applied_at" timestamp with time zone NOT NULL DEFAULT now(),
  "dry_run"    boolean     NOT NULL DEFAULT false,
  "counts"     jsonb       NOT NULL DEFAULT '{}',
  "error"      text
);
-- Ensure all columns exist on pre-existing tables (idempotent guard)
ALTER TABLE "_conversions" ADD COLUMN IF NOT EXISTS "op_key" text;
ALTER TABLE "_conversions" ADD COLUMN IF NOT EXISTS "applied_at" timestamp with time zone DEFAULT now();
ALTER TABLE "_conversions" ADD COLUMN IF NOT EXISTS "dry_run" boolean DEFAULT false;
ALTER TABLE "_conversions" ADD COLUMN IF NOT EXISTS "counts" jsonb DEFAULT '{}';
ALTER TABLE "_conversions" ADD COLUMN IF NOT EXISTS "error" text;

-- ─── Mark all legacy migration files as applied ───────────────────────────────
-- Prevents the runner from re-executing these on existing pods that already
-- have the schema built up incrementally. On a fresh pod this baseline
-- creates everything, so the legacy files must be skipped.

INSERT INTO "_migrations" ("filename") VALUES
  ('0000_core_infrastructure.sql'),
  ('0001_knowledge_graph.sql'),
  ('0002_project_management.sql'),
  ('0003_collaboration.sql'),
  ('0003_sparkling_thundra.sql'),
  ('001_add_timescale_compression.sql'),
  ('0004_intelligence.sql'),
  ('0005_user_preferences.sql'),
  ('0006_security_policies.sql'),
  ('0007_relations_metadata.sql'),
  ('0007_system_seed.sql'),
  ('0008_admin_invitations.sql'),
  ('0009_provisioning_tokens.sql'),
  ('0010_add_events_id_unique_index.sql'),
  ('0011_fix_chat_threads_schema.sql'),
  ('0012_fix_views_schema.sql'),
  ('0013_fix_user_preferences_schema.sql'),
  ('0015.2_add_message_links.sql'),
  ('0015_add_documents_type_column.sql'),
  ('0016_backfill_whiteboards_storage.sql'),
  ('0017_add_profiles_self_reference_fk.sql'),
  ('0018_add_documents_missing_columns.sql'),
  ('0019_add_views_scope_profiles.sql'),
  ('0019_fix_document_versions_schema.sql'),
  ('0020_add_view_composition.sql'),
  ('0020_migrate_projects_to_entities.sql'),
  ('0021_default_workspace_home_bento.sql'),
  ('0021_remove_project_ids_columns.sql'),
  ('0022_drop_projects_table.sql'),
  ('0023_seed_system_profiles.sql'),
  ('0024_add_entities_document_id_index.sql'),
  ('0025_add_sharing_capabilities.sql'),
  ('0026_add_chat_threads_workspace_id.sql'),
  ('0027_intelligence_commands.sql'),
  ('0028_command_runs.sql'),
  ('0029_documents_entity_id.sql'),
  ('0030_fix_thread_entities_documents_schema.sql'),
  ('0031_add_document_sessions_columns.sql'),
  ('0031_system_settings.sql'),
  ('0032_ai_agent_users.sql'),
  ('0033_relation_defs_profile_relations.sql'),
  ('0033_secrets_vault.sql'),
  ('0034_proposals_agent_user_expiry.sql'),
  ('0034_seed_default_relation_defs.sql'),
  ('0035_consolidate_data_model.sql'),
  ('0035_create_message_links.sql'),
  ('0036_fix_resource_shares_schema.sql'),
  ('0036_service_secrets.sql'),
  ('0037_channel_mcp_server_ids.sql'),
  ('0037_proposals_thread_linkage.sql'),
  ('0037_rebuild_intelligence_services.sql'),
  ('0038_channels_refactor.sql'),
  ('0038_intelligence_service_key_encryption.sql'),
  ('0038_widget_definitions.sql'),
  ('0039_profile_scoped_property_defs.sql'),
  ('0040_profile_shared_scope.sql'),
  ('0041_a2ai_channels.sql'),
  ('0042_mcp_approved.sql'),
  ('0043_mcp_endpoint.sql'),
  ('0044_api_keys_type_description.sql'),
  ('0045_intelligence_service_health_status.sql'),
  ('0046_entities_system_data.sql'),
  ('0047_session_scoped_memory.sql'),
  ('0047_skills_kind_scope_agent_types.sql'),
  ('0048_session_last_activity.sql'),
  ('0049_align_entity_templates.sql'),
  ('0049_thread_channel_type_and_agent_governance.sql'),
  ('0050_create_mcp_servers.sql'),
  ('0050_drop_agent_type_check_constraint.sql'),
  ('0051_channel_connections.sql'),
  ('0051_rename_channels_mcp_server_id.sql'),
  ('0052_channel_connections_pod_wide.sql'),
  ('0052_profile_slug_scoped_unique.sql'),
  ('0053_automations.sql'),
  ('0053_drop_old_profiles_slug_idx.sql'),
  ('0054_entity_external_links.sql'),
  ('0054_profile_semantic_slug.sql'),
  ('0055_performance_indexes.sql'),
  ('0056_widget_native_columns.sql'),
  ('0057_unified_relations.sql'),
  ('0058_skill_triggers.sql'),
  ('0058_unified_invites.sql'),
  ('0059_invites_consistency_check.sql'),
  ('0059_notifications.sql'),
  ('0060_entity_scope_column.sql'),
  ('0060_sync_tables.sql'),
  ('0061_profile_entity_scope.sql'),
  ('0062_entities_workspace_id_nullable.sql'),
  ('0063_relations_indexes.sql'),
  ('0064_channel_purpose.sql'),
  ('0064_property_defs_profile_scoped_unique.sql'),
  ('0065_property_defs_workspace_scope.sql'),
  ('0066_channel_system_v2.sql'),
  ('0099_schema_reconciliation.sql'),
  ('0101_sync_generation_split_brain.sql'),
  ('0102_feed_channels_index.sql'),
  ('0036_channel_members.sql'),
  ('0103_message_reactions.sql'),
  ('0104_channel_member_last_read.sql')
ON CONFLICT ("filename") DO NOTHING;

-- ── Focus Sessions (0114_focus_sessions.sql catch-up) ────────────────────────
CREATE TABLE IF NOT EXISTS "focus_sessions" (
  "id"               uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  -- Nullable since 0136: project-scoped sessions span workspaces (projectId anchors them).
  "workspace_id"     text,
  "user_id"          text        NOT NULL,
  "correlation_id"   text,
  "goal"             text        NOT NULL,
  "status"           text        NOT NULL DEFAULT 'active',
  -- 0240: typed origin discriminator. Replaces sniffing metadata.automationId
  -- to tell an automation run from a real work session.
  "origin"           text,
  "template_id"      text,
  "expected_outputs" jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "channel_id"       uuid,
  "progress"         integer,
  "agent_ids"        text[]      NOT NULL DEFAULT ARRAY[]::text[],
  "closed_at"        timestamptz,
  -- Project scope (0136): FK to entities.id (projects are entities).
  "project_id"       uuid,
  "started_at"       timestamptz NOT NULL DEFAULT now(),
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_focus_sessions_correlation_id"
  ON "focus_sessions" ("correlation_id")
  WHERE "correlation_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_workspace_id" ON "focus_sessions" ("workspace_id");
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_user_id"      ON "focus_sessions" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_status"       ON "focus_sessions" ("status");
-- Project-scoped session lookup (0136)
CREATE INDEX IF NOT EXISTS idx_focus_sessions_project_id ON "focus_sessions" ("project_id");
-- Process North Star subject spine (0139)
ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS subject_entity_id uuid;
CREATE INDEX IF NOT EXISTS idx_focus_sessions_subject_entity_id ON focus_sessions (subject_entity_id);
-- First-class playbook stages (0159): active stage pointer (nullable).
ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS current_stage text;
ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS stage_history jsonb NOT NULL DEFAULT '[]'::jsonb;
-- Free-form session metadata bag (0160): shallow-merged by PATCH + session_update.
ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
-- One active session per channel + covering index for per-message lookup (0121)
CREATE UNIQUE INDEX IF NOT EXISTS idx_focus_sessions_active_channel
  ON focus_sessions (channel_id)
  WHERE status = 'active' AND channel_id IS NOT NULL;
-- Any-status room lookup (0298): the 0297 room triggers + lens container reads.
CREATE INDEX IF NOT EXISTS idx_focus_sessions_channel_id ON focus_sessions (channel_id);
-- "Does this rule run have a session?" anti-joins (0303): lens rule-run read,
-- run ledger, run reaper.
CREATE INDEX IF NOT EXISTS idx_focus_sessions_automation_run_id
  ON focus_sessions ((metadata->>'automationRunId'))
  WHERE (metadata->>'automationRunId') IS NOT NULL;

-- proposals → focus_sessions link (placed here: FK target must exist first)
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "session_id" uuid REFERENCES "focus_sessions"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "idx_proposals_session_id"
  ON "proposals" ("session_id");

-- ── Wave B3: provenance columns on the knowledge-graph core (catch-up; see
--    migration 0107_provenance_columns.sql). Additive + NULLABLE + idempotent. ──
ALTER TABLE entities  ADD COLUMN IF NOT EXISTS created_by_kind    text;
ALTER TABLE entities  ADD COLUMN IF NOT EXISTS created_by_user_id text;
ALTER TABLE entities  ADD COLUMN IF NOT EXISTS agent_user_id      text;
ALTER TABLE entities  ADD COLUMN IF NOT EXISTS source_proposal_id uuid;
ALTER TABLE entities  ADD COLUMN IF NOT EXISTS correlation_id     uuid;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS created_by_kind    text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS created_by_user_id text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS agent_user_id      text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS source_proposal_id uuid;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS correlation_id     uuid;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS created_by_kind    text;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS created_by_user_id text;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS agent_user_id      text;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS source_proposal_id uuid;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS correlation_id     uuid;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['entities','documents','relations'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_created_by_user_id_fkey') THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL', t, t || '_created_by_user_id_fkey');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_agent_user_id_fkey') THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (agent_user_id) REFERENCES users(id) ON DELETE SET NULL', t, t || '_agent_user_id_fkey');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_source_proposal_id_fkey') THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (source_proposal_id) REFERENCES proposals(id) ON DELETE SET NULL', t, t || '_source_proposal_id_fkey');
    END IF;
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (agent_user_id)      WHERE agent_user_id      IS NOT NULL', t || '_agent_user_id_idx',      t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (correlation_id)     WHERE correlation_id     IS NOT NULL', t || '_correlation_id_idx',     t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (source_proposal_id) WHERE source_proposal_id IS NOT NULL', t || '_source_proposal_id_idx', t);
  END LOOP;
END $$;

-- ── Artifacts (0125_artifacts.sql catch-up) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS "artifacts" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  -- NULLABLE since 0245: NULL = a pod-personal artifact, owned by user_id and
  -- floored to that owner by the access layer. A pod-personal session must be
  -- able to record what it produced.
  "workspace_id" text,
  "user_id"      text        NOT NULL,
  "kind"         text        NOT NULL,
  "ref_id"       text,
  "cell_key"     text,
  "props"        jsonb,
  "title"        text        NOT NULL,
  "origin_kind"  text        NOT NULL DEFAULT 'user',
  "actor_id"     text,
  "session_id"   uuid,
  "state"        text        NOT NULL DEFAULT 'working',
  "placement"    text        NOT NULL DEFAULT 'desk',
  "kept_at"      timestamptz,
  "swept_at"     timestamptz,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_artifacts_workspace_state"
  ON "artifacts" ("workspace_id", "state");
CREATE INDEX IF NOT EXISTS "idx_artifacts_session_id"
  ON "artifacts" ("session_id")
  WHERE "session_id" IS NOT NULL;

-- Session output-ledger idempotency (0246). The declared-slot claim is part of
-- the key: the same object may satisfy two different `expectedOutputs` labels.
-- COALESCE because a unique index treats NULLs as distinct, which would exempt
-- the unlabelled rows this guard exists to dedupe.
CREATE UNIQUE INDEX IF NOT EXISTS "artifacts_session_ref_unique"
  ON "artifacts" (
    "session_id",
    "kind",
    "ref_id",
    (COALESCE("props"->>'expectedLabel', ''))
  )
  WHERE "session_id" IS NOT NULL
    AND "ref_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_artifacts_user_id"
  ON "artifacts" ("user_id");
-- 0567: the documents read rule's per-row probe (session-document artifacts
-- by the object they point at).
CREATE INDEX IF NOT EXISTS "idx_artifacts_session_ref_id"
  ON "artifacts" ("ref_id")
  WHERE "session_id" IS NOT NULL
    AND "ref_id" IS NOT NULL;

-- ── Playbooks & Capability Substrate (0126_playbooks_capability_substrate.sql catch-up) ──
CREATE TABLE IF NOT EXISTS "tools" (
  "id"             uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id"   uuid,
  "created_by"     text        NOT NULL,
  -- 0445: the agent that authored it (the actor); NULL for a person's own.
  "agent_user_id"  text        REFERENCES "users"("id") ON DELETE SET NULL,
  "name"           text        NOT NULL,
  "description"    text,
  "kind"           text        NOT NULL,
  "input_schema"   jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "credential_ref" text,
  "executor"       text        NOT NULL DEFAULT 'is-agent',
  "config"         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "status"         text        NOT NULL DEFAULT 'active',
  "approved"       boolean     NOT NULL DEFAULT false,
  "capabilities"   jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "metadata"       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  "updated_at"     timestamptz NOT NULL DEFAULT now()
);
-- Per-capability approval gate (mig 0143). IF NOT EXISTS so a pre-existing tools
-- table picks it up on catch-up.
ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "approved" boolean NOT NULL DEFAULT false;
-- Structured verb catalog — the capability-matrix axis (mig 0145).
ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "capabilities" jsonb NOT NULL DEFAULT '[]'::jsonb;
-- Dynamic auth binding — credential resolves per principal/entity (mig 0146).
ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "auth_binding" text NOT NULL DEFAULT 'static';
CREATE INDEX IF NOT EXISTS "idx_tools_workspace_id" ON "tools" ("workspace_id");
CREATE INDEX IF NOT EXISTS "idx_tools_kind"         ON "tools" ("kind");
CREATE INDEX IF NOT EXISTS "idx_tools_approved"     ON "tools" ("approved");
CREATE INDEX IF NOT EXISTS "idx_tools_agent_user_id" ON "tools" ("agent_user_id");
-- Generalized from the old nango://-only index (mig 0132 → 0140): ONE pod-wide
-- tool per distinct non-null credential_ref, scheme-agnostic. NULL credential_ref
-- (builtin/script) and workspace-scoped tools are excluded.
DROP INDEX IF EXISTS "idx_tools_provider_cred";
CREATE UNIQUE INDEX IF NOT EXISTS "idx_tools_podwide_credential_ref" ON "tools" ("credential_ref")
  WHERE credential_ref IS NOT NULL AND workspace_id IS NULL;
-- Several ways to connect (mig 0491): a method row points at its anchor tool.
ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "method_of" uuid REFERENCES "tools"("id") ON DELETE CASCADE;
ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "auth_method" text;
CREATE UNIQUE INDEX IF NOT EXISTS "idx_tools_method_of_auth_method" ON "tools" ("method_of", "auth_method")
  WHERE method_of IS NOT NULL;

-- Capability CONTAINERS (mig 0147) — named bundles grouping tools/skills/built-ins.
-- Parts attach via `links`: part --member_of--> capability. Born NOT approved.
CREATE TABLE IF NOT EXISTS "capabilities" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid,
  "created_by"   text        NOT NULL,
  -- 0445: the agent that authored it (the actor); NULL for a person's own.
  "agent_user_id" text       REFERENCES "users"("id") ON DELETE SET NULL,
  "name"         text        NOT NULL,
  "description"  text,
  "approved"     boolean     NOT NULL DEFAULT false,
  -- Container ADDRESS: the capability template this container was instantiated
  -- from (0242). Unique per scope — see capabilities_template_key_scope_uq.
  "template_key" text,
  "metadata"     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_capabilities_workspace_id" ON "capabilities" ("workspace_id");
CREATE INDEX IF NOT EXISTS "idx_capabilities_created_by"   ON "capabilities" ("created_by");
CREATE INDEX IF NOT EXISTS "idx_capabilities_agent_user_id" ON "capabilities" ("agent_user_id");
CREATE INDEX IF NOT EXISTS "idx_capabilities_template_key" ON "capabilities" ("template_key");
-- NULL workspace_id coalesced to a sentinel so pod-wide containers participate
-- in uniqueness (plain UNIQUE would treat NULLs as distinct). 0242.
CREATE UNIQUE INDEX IF NOT EXISTS "capabilities_template_key_scope_uq"
  ON "capabilities" (
    COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid),
    "template_key"
  )
  WHERE "template_key" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "playbooks" (
  "id"               uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id"     uuid,
  "created_by"       text        NOT NULL,
  -- 0442: the agent that authored it (the actor); NULL for a person's own.
  "agent_user_id"    text        REFERENCES "users"("id") ON DELETE SET NULL,
  "name"             text        NOT NULL,
  "description"      text,
  "goal_template"    text        NOT NULL,
  "params"           jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "input_strategy"   jsonb       NOT NULL DEFAULT '{"kind":"none"}'::jsonb,
  "channel_spec"     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "expected_outputs" jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "schedule"         jsonb,
  "executor"         text        NOT NULL DEFAULT 'is-agent',
  "status"           text        NOT NULL DEFAULT 'draft',
  -- 0240: 'session' (a template of one work unit) vs 'project' (an engagement
  -- blueprint whose ordered `stages` reference session playbooks). NULL reads
  -- as 'session'.
  "scope"            text,
  "metadata"         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_playbooks_workspace_id" ON "playbooks" ("workspace_id");
CREATE INDEX IF NOT EXISTS "idx_playbooks_status"       ON "playbooks" ("status");
CREATE INDEX IF NOT EXISTS "idx_playbooks_agent_user_id" ON "playbooks" ("agent_user_id");
-- TOCTOU race backstop (0227): at-most-one non-archived playbook per
-- (workspace | pod-wide, lower(name)). NULL workspace coalesced to sentinel so
-- pod-wide rows participate. Soft-archive of pre-existing name clones is only
-- in 0227_playbooks_workspace_name_unique.sql (baseline assumes clean seed).
CREATE UNIQUE INDEX IF NOT EXISTS "playbooks_workspace_name_active_uq"
  ON "playbooks" (
    COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(name)
  )
  WHERE status <> 'archived';
-- Process North Star subject spine (0139)
ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS flow_automation_id uuid;
CREATE INDEX IF NOT EXISTS idx_playbooks_flow_automation_id ON playbooks (flow_automation_id);
ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS subject_profile jsonb;
-- First-class playbook stages (0159): PlaybookStage[] (empty = progress-only).
ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS stages jsonb NOT NULL DEFAULT '[]'::jsonb;
-- Workflow-definition versioning (0198): monotonic counter bumped on a governed
-- definition change; the per-run definition_snapshot diffs against it.
ALTER TABLE playbooks ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS "links" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid,
  "from_type"    text        NOT NULL,
  "from_id"      text        NOT NULL,
  "to_type"      text        NOT NULL,
  "to_id"        text        NOT NULL,
  "link_type"    text        NOT NULL,
  "metadata"     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "created_by"   text,
  "created_at"   timestamptz NOT NULL DEFAULT now()
);
-- History (0495): a state, the release facts, a settle snapshot, a successor
-- and when the link became true (schema/links.ts LINK_STATES).
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "state" text NOT NULL DEFAULT 'active'
  CONSTRAINT "links_state_check" CHECK ("state" IN ('active', 'released', 'voided'));
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz DEFAULT now();
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "released_at" timestamptz;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "released_by" text;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "release_reason" text;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "settled" jsonb;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "replaced_by_link_id" uuid
  REFERENCES "links"("id") ON DELETE SET NULL;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "valid_from" timestamptz;
CREATE INDEX IF NOT EXISTS "idx_links_replaced_by"
  ON "links" ("replaced_by_link_id")
  WHERE "replaced_by_link_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_links_from" ON "links" ("from_type", "from_id");
CREATE INDEX IF NOT EXISTS "idx_links_to"   ON "links" ("to_type", "to_id");
CREATE INDEX IF NOT EXISTS "idx_links_type" ON "links" ("link_type");
-- Made partial on active links by 0535 (it runs after this file on a fresh
-- pod); see `LINK_UNIQUE_EDGE_CONFLICT`.
CREATE UNIQUE INDEX IF NOT EXISTS "idx_links_unique_edge"
  ON "links" ("from_type", "from_id", "to_type", "to_id", "link_type");

-- focus_sessions → playbooks link (placed here: FK target must exist first)
ALTER TABLE "focus_sessions"
  ADD COLUMN IF NOT EXISTS "playbook_id" uuid REFERENCES "playbooks"("id") ON DELETE SET NULL;
-- `playbook_id` (0126) — indexed below but never created in this baseline.
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "playbook_id" uuid;

CREATE INDEX IF NOT EXISTS "idx_focus_sessions_playbook_id"
  ON "focus_sessions" ("playbook_id")
  WHERE "playbook_id" IS NOT NULL;
-- 0427: one live run per object. A run started by the run door holds its
-- object's one live slot; at most one live slot-holder per (playbook,
-- subject, owner).
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "one_live_per_subject" boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_focus_sessions_one_live_run"
  ON "focus_sessions" ("playbook_id", "subject_entity_id", "user_id")
  WHERE "one_live_per_subject" AND "status" IN ('active', 'paused', 'forming', 'stale');

-- ── Playbook Runs (0129_playbook_runs.sql catch-up) ───────────────────────────
-- The run ledger — one row per execution of a Playbook (executor spine, P3).
-- FKs to playbooks + focus_sessions, both of which exist above.
CREATE TABLE IF NOT EXISTS "playbook_runs" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid,
  "playbook_id"  uuid        NOT NULL REFERENCES "playbooks"("id") ON DELETE CASCADE,
  "session_id"   uuid        REFERENCES "focus_sessions"("id") ON DELETE SET NULL,
  "executor"     text        NOT NULL,
  "status"       text        NOT NULL DEFAULT 'running',
  "input"        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "summary"      text,
  "error"        text,
  "started_at"   timestamptz NOT NULL DEFAULT now(),
  "completed_at" timestamptz,
  "created_by"   text        NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_playbook_runs_playbook_id"
  ON "playbook_runs" ("playbook_id");
CREATE INDEX IF NOT EXISTS "idx_playbook_runs_session_id"
  ON "playbook_runs" ("session_id")
  WHERE "session_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_playbook_runs_workspace_status"
  ON "playbook_runs" ("workspace_id", "status");
-- Per-run executed definition snapshot + replay lineage (0198).
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "definition_snapshot" jsonb;
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "replay_of" uuid;
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "external_agent" jsonb;
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "stop_reason" text;  -- 0361 ('budget' = an unattended run ended at its limit)
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "run_on" jsonb;  -- 0403 (who ran it and why: RunOn)
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "generation" jsonb;  -- 0417 (a one-shot run's record: prompt, model, tokens, proposal)
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "holder" jsonb;  -- 0446 (who holds it, when it was claimed)
ALTER TABLE "playbook_runs" ADD COLUMN IF NOT EXISTS "agent_user_id" text;  -- 0446 (the agent that started it; created_by = the person)
ALTER TABLE "playbook_runs" ALTER COLUMN "status" DROP DEFAULT;  -- 0446 (every birth names its status and holder)
CREATE INDEX IF NOT EXISTS "idx_playbook_runs_generation_subject"
  ON "playbook_runs" ("playbook_id", (("generation"->>'subjectId')))
  WHERE "generation" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_playbook_runs_external_agent_active"
  ON "playbook_runs" ((("external_agent"->>'status')))
  WHERE "external_agent" IS NOT NULL;

-- ── Playbook Automations (0179_playbook_automations.sql catch-up) ─────────────
-- First-class, editable composition of a playbook's automations (promotes the
-- read-only `automation --member_of--> playbook` link edges). Soft links: no FK
-- to playbooks or automations (enforced at the application layer). Since 0425
-- the ONE store of a playbook's automations: its schedule (role `schedule`),
-- its canvas flow (`flow`), its activators (`activator`), its members.
CREATE TABLE IF NOT EXISTS "playbook_automations" (
  "id"            uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "playbook_id"   uuid        NOT NULL,
  "automation_id" uuid        NOT NULL,
  "role"          text,
  "sort_order"    integer,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_playbook_automations_unique"
  ON "playbook_automations" ("playbook_id", "automation_id");
CREATE INDEX IF NOT EXISTS "idx_playbook_automations_playbook_id"
  ON "playbook_automations" ("playbook_id");

-- ── Playbook Enrollments (0180_playbook_enrollments.sql catch-up) ─────────────
-- Entity ↔ playbook enrollment, many entities per playbook (promotes the single
-- focus_sessions.subject_entity_id fake). Soft links: no FK on entity_id or
-- playbook_id. `status` is plain text (active/paused/completed/cancelled).
-- SECURITY: the enrollment WRITE path MUST enforce workspace-visibility on
-- entity_id at the application layer (no FK → IDOR risk); mirror the guard at
-- packages/jobs/src/workers/automation-executor.ts:1632-1648.
CREATE TABLE IF NOT EXISTS "playbook_enrollments" (
  "id"          uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "playbook_id" uuid        NOT NULL,
  "entity_id"   uuid        NOT NULL,
  "status"      text        NOT NULL DEFAULT 'active',
  "step_state"  jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "enrolled_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at"  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_playbook_enrollments_unique"
  ON "playbook_enrollments" ("playbook_id", "entity_id");
CREATE INDEX IF NOT EXISTS "idx_playbook_enrollments_playbook_id"
  ON "playbook_enrollments" ("playbook_id");
CREATE INDEX IF NOT EXISTS "idx_playbook_enrollments_entity_id"
  ON "playbook_enrollments" ("entity_id");

-- ── Project Members (project-centric-scope, 0134 catch-up) ────────────────────
-- Project-level access control. `project_id` references ENTITIES (projects are
-- entities, profileSlug='project') — see migration 0134. This table predates the
-- single-directory migration discipline (it was created via drizzle-kit push and
-- never captured in a numbered migration), so it is materialised here so a fresh
-- pod boots with it directly; 0134 then no-ops on the already-correct FK.
CREATE TABLE IF NOT EXISTS "project_members" (
  "id"          uuid        PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id"  uuid        NOT NULL CONSTRAINT "project_members_project_id_entities_id_fk"
                              REFERENCES "entities"("id") ON DELETE CASCADE,
  "user_id"     text        NOT NULL,
  "role"        text        NOT NULL DEFAULT 'viewer',
  "invited_by"  text,
  "invited_at"  timestamptz NOT NULL DEFAULT now(),
  "created_at"  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "project_user_unique" UNIQUE ("project_id", "user_id")
);
CREATE INDEX IF NOT EXISTS "idx_project_members_project"
  ON "project_members" ("project_id");
CREATE INDEX IF NOT EXISTS "idx_project_members_user"
  ON "project_members" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_project_members_user_project"
  ON "project_members" ("user_id", "project_id");
-- 0276: provenance of a link-granted (guest) membership. No FK here
-- (resource_shares FK is added by 0276).
ALTER TABLE "project_members" ADD COLUMN IF NOT EXISTS "granted_via_share_id" uuid;

-- ── Capability Templates (templates-as-data, 0144 catch-up) ───────────────────
-- (capability_templates table removed in 0154 — the Control Plane is the single
-- source of truth for capability templates; the pod stores none. See 0154.)

-- ── Provider Integrations (0150 catch-up) ─────────────────────────────────────
-- Credential backend registry + secrets FK. See migration 0150 for the seeded
-- provider rows (nango, vault, unipile).
CREATE TABLE IF NOT EXISTS "providers" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"            text NOT NULL UNIQUE,
  "display_name"    text NOT NULL,
  "description"     text,
  "backend_type"    text NOT NULL,
  "logo_url"        text,
  "metadata"        jsonb NOT NULL DEFAULT '{}',
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_providers_backend_type" ON "providers" ("backend_type");

CREATE TABLE IF NOT EXISTS "provider_integrations" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "provider_id"     uuid NOT NULL REFERENCES "providers"("id") ON DELETE CASCADE,
  "slug"            text NOT NULL,
  "display_name"    text NOT NULL,
  "description"     text,
  "backend_config"  jsonb NOT NULL DEFAULT '{}',
  "logo_url"        text,
  "metadata"        jsonb NOT NULL DEFAULT '{}',
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_provider_integrations_provider_id"
  ON "provider_integrations" ("provider_id");
CREATE UNIQUE INDEX IF NOT EXISTS "idx_provider_integrations_provider_slug"
  ON "provider_integrations" ("provider_id", "slug");

-- capability_template_cache — pod-local CACHE of the CP capability-template
-- catalog (0155). Stale-while-revalidate mirror so the catalog never blocks on
-- the CP. NOT a source of truth — the Control Plane owns the catalog.
CREATE TABLE IF NOT EXISTS "capability_template_cache" (
  "key"         text        PRIMARY KEY,
  "name"        text        NOT NULL,
  "description" text,
  "definition"  jsonb       NOT NULL,
  "synced_at"   timestamptz NOT NULL DEFAULT now()
);

-- cp_catalog_cache — pod-local CACHE across all four marketplace kinds
-- (capability | automation | template | cell) (0184). Generalizes
-- capability_template_cache above (kept, unchanged) with a `kind` column and a
-- `source` column (the catalog provider base URL) so a future federated
-- catalog provider is a sync-list entry, never a schema change.
CREATE TABLE IF NOT EXISTS "cp_catalog_cache" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "source"       text        NOT NULL,
  "kind"         text        NOT NULL,
  "slug"         text        NOT NULL,
  "name"         text        NOT NULL,
  "description"  text,
  "version"      text,
  "tier"         text,
  "vendor"       text,
  "tags"         text[],
  "content_hash" text,
  "definition"   jsonb,
  "retired_at"   timestamptz,
  "replaced_by_slug" text,
  "retired_reason" text,
  "synced_at"    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_cp_catalog_cache_source_kind_slug"
  ON "cp_catalog_cache" ("source", "kind", "slug");
CREATE INDEX IF NOT EXISTS "idx_cp_catalog_cache_kind" ON "cp_catalog_cache" ("kind");

-- channel_egress — channel-AGNOSTIC outbound action outbox (0162). An external
-- adapter (e.g. the Discord bridge) pulls pending rows and executes them so the
-- backend can stop calling external systems directly. No provider specifics in
-- column names — external_source + external_id name the target generically.
CREATE TABLE IF NOT EXISTS "channel_egress" (
  "id"               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "external_source"  text        NOT NULL,
  "external_id"      text        NOT NULL,
  "kind"             text        NOT NULL,
  "payload"          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "status"           text        NOT NULL DEFAULT 'pending',
  "attempts"         integer     NOT NULL DEFAULT 0,
  "last_error"       text,
  "workspace_id"     uuid,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "delivered_at"     timestamptz
);
CREATE INDEX IF NOT EXISTS "channel_egress_status_created_idx"
  ON "channel_egress" ("status", "created_at");

-- entity_centrality — global PageRank score per entity (Horizon Phase 3, 0168).
-- SIDE table (not a column on the hot `entities` table) so the score is freely
-- recomputable by the PageRank batch job. `score` is raw PageRank mass; Horizon
-- normalizes it to [0,1] over the candidate pool at read time.
CREATE TABLE IF NOT EXISTS "entity_centrality" (
  "entity_id"   uuid        PRIMARY KEY
                REFERENCES "entities"("id") ON DELETE CASCADE,
  "user_id"     text        NOT NULL,
  "score"       double precision NOT NULL DEFAULT 0,
  "computed_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_entity_centrality_user"
  ON "entity_centrality" ("user_id");

-- ── Firewall floor (0169) ─────────────────────────────────────────────────────
-- The 'client-comms' branch_purpose role is IMMUTABLE. A BEFORE UPDATE trigger
-- (not a CHECK — CHECK cannot see OLD) refuses reclassifying a client-comms
-- channel away from client-comms, regardless of app code. Idempotent for fresh
-- pods. See migration 0169.
CREATE OR REPLACE FUNCTION synap_guard_branch_purpose_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.branch_purpose = 'client-comms'
     AND NEW.branch_purpose IS DISTINCT FROM 'client-comms' THEN
    RAISE EXCEPTION
      'firewall: channel % branch_purpose ''client-comms'' is immutable — refused reclassify to %',
      OLD.id, COALESCE(NEW.branch_purpose, 'NULL')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_channels_branch_purpose_immutable ON channels;
CREATE TRIGGER trg_channels_branch_purpose_immutable
  BEFORE UPDATE OF branch_purpose ON channels
  FOR EACH ROW
  WHEN (OLD.branch_purpose IS DISTINCT FROM NEW.branch_purpose)
  EXECUTE FUNCTION synap_guard_branch_purpose_immutable();

-- governance_rules — the ONE store for agent/pod auto-approve policy
-- (Governance Convergence Plan, Phase A, 0215). Additive; resolver + engine
-- wiring land in a separate wave. `verdict` is NEVER 'deny' — denial stays a
-- CBAC/floor concern, never a user-authored rule.
DO $$ BEGIN
  CREATE TYPE governance_principal AS ENUM ('agent', 'any');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE governance_scope AS ENUM ('workspace', 'pod');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE governance_target AS ENUM ('action', 'profile', 'capability', 'connection');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
-- 0260: connection target (idempotent for a pre-0260 baseline).
ALTER TYPE governance_target ADD VALUE IF NOT EXISTS 'connection';
-- 0320: the `class` principal ("for all computers").
ALTER TYPE governance_principal ADD VALUE IF NOT EXISTS 'class';
DO $$ BEGIN
  CREATE TYPE governance_verdict AS ENUM ('auto', 'propose');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
-- 0381: `deny`, a person's stored "Never" (founder decision G3).
ALTER TYPE governance_verdict ADD VALUE IF NOT EXISTS 'deny';

CREATE TABLE IF NOT EXISTS "governance_rules" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "principal_kind"      governance_principal NOT NULL,
  "agent_user_id"       text,
  "scope_kind"          governance_scope NOT NULL,
  "workspace_id"        uuid,
  "target_kind"         governance_target NOT NULL,
  "target_pattern"      text NOT NULL,
  "target_profile"      text,
  "verdict"             governance_verdict NOT NULL,
  "source_proposal_id"  uuid,
  "created_by"          text NOT NULL,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  "revoked_at"          timestamptz,
  "expires_at"          timestamptz,
  "revoked_reason"      text
);
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "principal_kind" governance_principal;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "agent_user_id" text;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "principal_class" text; -- 0320
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "scope_kind" governance_scope;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "target_kind" governance_target;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "target_pattern" text;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "target_profile" text;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "verdict" governance_verdict;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "source_proposal_id" uuid;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "revoked_at" timestamptz;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "expires_at" timestamptz;
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "revoked_reason" text; -- 0380
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "target_subject_id" uuid; -- 0420
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "target_subject_version" integer; -- 0420
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "principal_owner_id" text; -- 0420
ALTER TABLE "governance_rules" ADD COLUMN IF NOT EXISTS "posture" text; -- 0536

CREATE INDEX IF NOT EXISTS "governance_rules_scope_principal_idx"
  ON "governance_rules" ("scope_kind", "workspace_id", "principal_kind", "agent_user_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "governance_rules_agent_active_idx"
  ON "governance_rules" ("agent_user_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "governance_rules_source_proposal_idx"
  ON "governance_rules" ("source_proposal_id");

-- proposal_cluster_mutes — durable per-pod mute of a rejection SHAPE-cluster
-- (0233). The calibration "Mark expected" was session-only; a row here persists
-- it so a muted rejection cluster stops surfacing in the rejected-clusters read.
-- fingerprint = the SAME computeProposalFingerprint the read produces.
-- Pod-scoped (no workspace). revoked_at NULL = active (soft unmute).
CREATE TABLE IF NOT EXISTS "proposal_cluster_mutes" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "fingerprint"  text NOT NULL,
  "created_by"   text NOT NULL,
  "created_at"   timestamp with time zone NOT NULL DEFAULT now(),
  "revoked_at"   timestamp with time zone
);
ALTER TABLE "proposal_cluster_mutes" ADD COLUMN IF NOT EXISTS "fingerprint" text;
ALTER TABLE "proposal_cluster_mutes" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "proposal_cluster_mutes" ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now();
ALTER TABLE "proposal_cluster_mutes" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;
-- At most ONE active mute per fingerprint (pod-wide); a revoke frees it to re-mute.
CREATE UNIQUE INDEX IF NOT EXISTS "proposal_cluster_mutes_active_uq"
  ON "proposal_cluster_mutes" ("fingerprint")
  WHERE "revoked_at" IS NULL;

-- capability_run_receipts — at-most-once claim for a DIRECT-run WRITE/external
-- capability verb (0219). The DIRECT path's analog of proposals.external_dispatched_at
-- (0209): a retry of a client-perceived-failure replays the stored result via the
-- (idempotency_key, dedup_bucket) CAS claim instead of re-firing an irreversible
-- send. Windowed (~10 min) like 0216. READ-only verbs never write a receipt.
CREATE TABLE IF NOT EXISTS "capability_run_receipts" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "idempotency_key" text NOT NULL,
  "dedup_bucket"    bigint DEFAULT floor(extract(epoch FROM now()) / 600),
  "user_id"         text NOT NULL,
  "workspace_id"    uuid,
  "skill_id"        uuid NOT NULL,
  "verb_id"         text,
  "status"          text NOT NULL DEFAULT 'claimed',
  "result"          jsonb,
  "correlation_id"  uuid,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "completed_at"    timestamptz
);
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "idempotency_key" text;
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "dedup_bucket" bigint DEFAULT floor(extract(epoch FROM now()) / 600);
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "skill_id" uuid;
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "verb_id" text;
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'claimed';
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "result" jsonb;
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "correlation_id" uuid;
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "created_at" timestamptz DEFAULT now();
ALTER TABLE "capability_run_receipts" ADD COLUMN IF NOT EXISTS "completed_at" timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS "capability_run_receipts_key_bucket_uq"
  ON "capability_run_receipts" ("idempotency_key", "dedup_bucket");
CREATE INDEX IF NOT EXISTS "capability_run_receipts_user_id_idx"
  ON "capability_run_receipts" ("user_id");

-- config_settings — a general, layered per-granularity config store that MIRRORS
-- governance_rules (0235). A specificity-ranking resolver (`resolveGuidelines`)
-- reads the rows; used first for GUIDELINES (key='guideline'): natural-language
-- intent injected into message.interpret. workspace_id NULL = pod-wide
-- (owner-floored by created_by on read).
DO $$ BEGIN
  CREATE TYPE config_scope_kind AS ENUM ('default', 'bridge', 'channelType', 'channel', 'shape', 'workKind');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
CREATE TABLE IF NOT EXISTS "config_settings" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "capability_id"  uuid,
  "scope_kind"     config_scope_kind NOT NULL,
  "scope_ref"      text,
  "key"            text NOT NULL,
  "value"          jsonb NOT NULL,
  "shape"          jsonb,
  "workspace_id"   uuid,
  "source"         text NOT NULL DEFAULT 'user',
  "created_by"     text NOT NULL,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  "revoked_at"     timestamptz
);
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "capability_id" uuid;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "scope_kind" config_scope_kind;
-- 0253: the workKind rung (idempotent for a pre-0253 baseline).
ALTER TYPE config_scope_kind ADD VALUE IF NOT EXISTS 'workKind';
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "scope_ref" text;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "key" text;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "value" jsonb;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "shape" jsonb;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "source" text NOT NULL DEFAULT 'user';
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "created_at" timestamptz NOT NULL DEFAULT now();
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "revoked_at" timestamptz;
-- 0258: data-type rungs + guideline versions (idempotent for a pre-0258 baseline).
ALTER TYPE config_scope_kind ADD VALUE IF NOT EXISTS 'sourceKind';
ALTER TYPE config_scope_kind ADD VALUE IF NOT EXISTS 'entityKind';
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "version" integer NOT NULL DEFAULT 1;
ALTER TABLE "config_settings" ADD COLUMN IF NOT EXISTS "supersedes_id" uuid;
CREATE UNIQUE INDEX IF NOT EXISTS "config_settings_supersedes_uq"
  ON "config_settings" ("supersedes_id")
  WHERE "supersedes_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "config_settings_key_scope_idx"
  ON "config_settings" ("key", "workspace_id", "scope_kind", "scope_ref")
  WHERE "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "config_settings_capability_idx"
  ON "config_settings" ("capability_id")
  WHERE "revoked_at" IS NULL;

-- governance_ceilings — the store for NUMERIC governance limits (0236), sibling
-- to governance_rules (verdicts). First axis: `daily_write_count` — a per-agent
-- (or pod-wide) cap on auto-executed writes/UTC-day; over it, would-be-auto
-- writes downgrade to a proposal (rung 2.56, tighten-only). Scoping MIRRORS
-- governance_rules (same principal/scope enums). No SQL default on limit_value:
-- the fallback default lives ONLY in the TS constant DEFAULT_DAILY_WRITE_CEILING
-- (@synap/governance-policy), consulted when no row matches.
DO $$ BEGIN
  CREATE TYPE governance_ceiling_axis AS ENUM ('daily_write_count');
EXCEPTION WHEN duplicate_object THEN null;
END $$;
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'pending_proposal_cap';
-- 0330: the caps fold.
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'automation_ai_dispatch_per_run';
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'automation_ai_dispatch_daily';
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'worker_pending_approvals';
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'worker_irreversible_sends_daily';
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'linkedin_invitations_daily';
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'linkedin_actions_daily';
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'compute_spend_daily_cents';
-- 0467: one agent's read-only recipe runs open at once for one person.
ALTER TYPE governance_ceiling_axis ADD VALUE IF NOT EXISTS 'read_recipe_open_runs';
CREATE TABLE IF NOT EXISTS "governance_ceilings" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "axis"                governance_ceiling_axis NOT NULL,
  "principal_kind"      governance_principal NOT NULL,
  "agent_user_id"       text,
  "scope_kind"          governance_scope NOT NULL,
  "workspace_id"        uuid,
  "limit_value"         integer NOT NULL,
  "source_proposal_id"  uuid,
  "created_by"          text NOT NULL,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  "revoked_at"          timestamptz,
  "expires_at"          timestamptz
);
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "axis" governance_ceiling_axis;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "principal_kind" governance_principal;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "agent_user_id" text;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "principal_class" text; -- 0320
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "scope_kind" governance_scope;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "workspace_id" uuid;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "limit_value" integer;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "source_proposal_id" uuid;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "revoked_at" timestamptz;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "expires_at" timestamptz;
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "subject_type" text; -- 0330
ALTER TABLE "governance_ceilings" ADD COLUMN IF NOT EXISTS "subject_id" text; -- 0330
CREATE INDEX IF NOT EXISTS "governance_ceilings_axis_scope_principal_idx"
  ON "governance_ceilings" ("axis", "scope_kind", "workspace_id", "principal_kind", "agent_user_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "governance_ceilings_agent_active_idx"
  ON "governance_ceilings" ("agent_user_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "governance_ceilings_source_proposal_idx"
  ON "governance_ceilings" ("source_proposal_id");

-- ── The Process Plane — typed tier discriminators (0240) ─────────────────────
-- Three additive, nullable columns that let the work tiers stop pretending to
-- be each other. Full rationale in migrations/0240_process_plane_tiers.sql.
-- Deliberately plain `text`, not DB enums: each vocabulary is an app-level
-- union that must extend without a migration (same reasoning as 0238's
-- governance_reason). The BACKFILL lives only in 0240 — a fresh database has no
-- pre-existing rows to reclassify.
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "origin" text;  -- 0240 (playbook | automation | agent — an automation run wearing a session's shape is no longer a JSONB sniff)
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_origin" ON "focus_sessions" ("origin");
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "title" varchar(200);  -- 0262 (short optional name, separate from goal)
-- 0267: binary acceptance criteria (SessionCriterion[]) — the contract a
-- session is graded against; the grade itself lives in session_evaluations.
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "criteria" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "criteria" jsonb NOT NULL DEFAULT '[]'::jsonb;
-- 0291: the ABSTRACT intents a playbook needs the pod to be able to do
-- (capability_intents vocabulary). Unread and unwritten since 0419 folded it
-- into `tools`; kept until a release carrying 0419 has shipped (forward-only).
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "required_intents" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "guidance" jsonb NOT NULL DEFAULT '[]'::jsonb;  -- 0411 (the rules a playbook follows, by kind or skill ref)
-- 0416: who runs a playbook by default (a PlaybookRunner; NULL = nobody
-- named), the tools every step needs (capability keys), and every kept
-- version of a playbook's definition — what a step pinned with `uses` runs.
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "runner" jsonb;
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "requires" jsonb NOT NULL DEFAULT '[]'::jsonb;
-- A playbook declares its work type (0501, decision 6b4012f0).
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "work" text NOT NULL DEFAULT 'work-folder';
DO $$
BEGIN
  ALTER TABLE "playbooks"
    ADD CONSTRAINT "playbooks_work_ck"
    CHECK ("work" IN ('code', 'work-folder'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- 0419: the ONE list of what a run of the playbook may use beyond its class
-- floor (run tools, intents, capabilities); "only these". Replaces
-- required_intents (kept one release for a rollback), grants links as run
-- tools, stages[].grants and the space's taskIntents.
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "tools" jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE TABLE IF NOT EXISTS "playbook_versions" (
  "playbook_id" uuid        NOT NULL,
  "version"     integer     NOT NULL,
  "definition"  jsonb       NOT NULL,
  "created_by"  text,
  "created_at"  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("playbook_id", "version")
);
-- 0422: one row per step entry of a playbook run (who works it, where, why it waits).
CREATE TABLE IF NOT EXISTS "session_stage_runs" (
  "id"                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "session_id"           uuid        NOT NULL,
  "playbook_run_id"      uuid,
  "stage_key"            text        NOT NULL,
  "attempt"              integer     NOT NULL DEFAULT 1,
  "runner_agent_user_id" text,
  "runner_via"           text        NOT NULL,
  "preset_key"           text,
  "computer_user_id"     text,
  "child_session_id"     uuid,
  "external_agent"       jsonb,
  "status"               text        NOT NULL DEFAULT 'running',
  "requires_report"      jsonb,
  "passed_over"          jsonb,
  "started_at"           timestamptz NOT NULL DEFAULT now(),
  "ended_at"             timestamptz
);
CREATE INDEX IF NOT EXISTS "session_stage_runs_session_stage_idx"
  ON "session_stage_runs" ("session_id", "stage_key");
-- 0424: a `forEach` step's batches and child runs.
ALTER TABLE "session_stage_runs" ADD COLUMN IF NOT EXISTS "fan_out" jsonb;
-- 0270: a session's OWN phases. `expected_outputs` and `criteria` above are
-- both seeded from the playbook and authorable afterwards; `stages` was the
-- missing third, and without it a session running no playbook could not have
-- phases at all. The run's gate still judges against
-- playbook_runs.definition_snapshot.stages — this is what the SESSION is doing.
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "stages" jsonb NOT NULL DEFAULT '[]'::jsonb;
-- 0272: the TRACK a session was born inside (project_tracks). Plain nullable
-- column here: `project_tracks` references `projects`, which the baseline does
-- not create (0151 does), so the FK is added by 0272 only.
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "track_id" uuid;
-- 0274: the STAGE of its track a session was filed at (not its own playbook
-- phase — that is `current_stage`). NULL = not filed at a stage.
ALTER TABLE "focus_sessions" ADD COLUMN IF NOT EXISTS "track_stage" text;
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_track_stage"
  ON "focus_sessions" ("track_id", "track_stage");
-- 0250 — the "blocked on you" read. A partial index whose predicate is the only
-- index-usable part of the owed-slot predicate (`owedSince` lives per-slot
-- inside the JSONB array and cannot key an index). See migration 0250.
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_owed_outputs"
  ON "focus_sessions" ("user_id")
  WHERE "expected_outputs" @> '[{"owner": "human"}]'::jsonb;
ALTER TABLE "playbooks" ADD COLUMN IF NOT EXISTS "scope" text;  -- 0240 (session template vs project/engagement blueprint; NULL reads as 'session')
CREATE INDEX IF NOT EXISTS "idx_playbooks_scope" ON "playbooks" ("scope");
-- NOTE: `projects.phase` is NOT declared here. The `projects` table is not part
-- of this baseline at all — it is created by 0151_consolidate_projects_table.sql
-- — so an ALTER on it here fails on a FRESH database with 42P01. The column is
-- owned by 0240_process_plane_tiers.sql:86, which runs after 0151. The
-- "add every new column to the baseline too" convention only holds for tables
-- the baseline actually creates.

-- ── renderer_bindings — the ONE renderer store (0243) ────────────────────────
-- Layered ABOVE the three legacy stores it replaces (workspaces.settings
-- .profileRenderers, profiles.default_renderers + the deprecated
-- default_*_renderer columns). Empty on arrival and INERT: the read rung lands
-- with NO writer, so resolution is byte-identical until a later wave adds the
-- write doors. Full rationale in migrations/0243_renderer_bindings.sql.
DO $$ BEGIN
  CREATE TYPE renderer_binding_scope AS ENUM ('user', 'workspace', 'pod', 'project');  -- 0487: project
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "renderer_bindings" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "scope_kind"          renderer_binding_scope NOT NULL,
  "user_id"             text,
  "workspace_id"        uuid REFERENCES "workspaces"("id") ON DELETE CASCADE,
  -- 0487: set when scope_kind = 'project'. Plain column here: `projects` is
  -- created by 0151, not this baseline, so its FK is added by 0487 only.
  "project_id"          uuid,
  "subject_kind"        text NOT NULL,   -- entity: the profile slug; else the object-nav kind
  "subject_id"          text,            -- NULL = the whole kind
  "content_kind"        text NOT NULL,   -- entity-detail | entity-card | entity-profile | collection
  "surface"             text NOT NULL DEFAULT 'app',  -- 0299: app | mcp-app
  "ref"                 jsonb NOT NULL,
  "source_proposal_id"  uuid,
  "created_by"          text NOT NULL,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  "revoked_at"          timestamptz
);

DO $$ BEGIN
  ALTER TABLE "renderer_bindings" ADD CONSTRAINT "renderer_bindings_scope_owner_check"
    CHECK (
      (scope_kind = 'user'      AND user_id IS NOT NULL) OR
      (scope_kind = 'workspace' AND workspace_id IS NOT NULL) OR
      (scope_kind::text = 'project' AND project_id IS NOT NULL) OR
      (scope_kind = 'pod')
    );
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "renderer_bindings_active_unique"
  ON "renderer_bindings" (
    "scope_kind",
    coalesce("user_id", ''),
    coalesce("workspace_id"::text, ''),
    coalesce("project_id"::text, ''),
    "subject_kind",
    coalesce("subject_id", ''),
    "content_kind",
    "surface"
  )
  WHERE "revoked_at" IS NULL;

CREATE INDEX IF NOT EXISTS "renderer_bindings_subject_idx"
  ON "renderer_bindings" ("subject_kind", "content_kind")
  WHERE "revoked_at" IS NULL;

CREATE INDEX IF NOT EXISTS "renderer_bindings_source_proposal_idx"
  ON "renderer_bindings" ("source_proposal_id");

CREATE INDEX IF NOT EXISTS "renderer_bindings_project_idx"
  ON "renderer_bindings" ("project_id")
  WHERE "project_id" IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Calendar feed tokens (0255)
-- Personal ICS calendar-feed tokens. One live token per user (v1).
-- Plaintext is shown once at mint/rotate; only sha256 hex is stored.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "calendar_feed_tokens" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"            text NOT NULL,
  "token_lookup_hash"  text NOT NULL,
  "token_prefix"       text,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "last_accessed_at"   timestamptz,
  "revoked_at"         timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS "calendar_feed_tokens_user_id_uidx"
  ON "calendar_feed_tokens" ("user_id");

CREATE UNIQUE INDEX IF NOT EXISTS "calendar_feed_tokens_token_lookup_hash_uidx"
  ON "calendar_feed_tokens" ("token_lookup_hash");

-- ---------------------------------------------------------------------------
-- Session evaluations (0267)
-- One row per criterion per attempt; latest row per criterion = current
-- verdict, a human row wins over any non-human row regardless of time.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "session_evaluations" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "session_id"     uuid NOT NULL REFERENCES "focus_sessions"("id") ON DELETE CASCADE,
  "user_id"        text NOT NULL,
  "workspace_id"   text,
  "criterion_key"  text NOT NULL,
  "criterion"      jsonb,
  "attempt"        integer NOT NULL DEFAULT 1,
  "verdict"        text NOT NULL CHECK ("verdict" IN ('pass', 'fail', 'unmeasured')),
  "evaluator_kind" text NOT NULL CHECK ("evaluator_kind" IN ('evidence', 'capability', 'judge', 'human')),
  "evaluator_id"   text,
  "evidence"       jsonb NOT NULL DEFAULT '{}'::jsonb,
  "rationale"      text,
  "created_at"     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_session_evaluations_session_id"
  ON "session_evaluations" ("session_id");
CREATE INDEX IF NOT EXISTS "idx_session_evaluations_session_criterion"
  ON "session_evaluations" ("session_id", "criterion_key", "created_at");

-- ---------------------------------------------------------------------------
-- Live session updates (0277): every write to focus_sessions /
-- session_evaluations NOTIFYs `focus_session_changed` with the session id only.
-- The api's session-changed listener is the ONE consumer. See migration 0277.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION synap_notify_focus_session_changed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('focus_session_changed', OLD.id::text);
  ELSE
    PERFORM pg_notify('focus_session_changed', NEW.id::text);
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION synap_notify_session_ledger_changed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('focus_session_changed', OLD.session_id::text);
  ELSE
    PERFORM pg_notify('focus_session_changed', NEW.session_id::text);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_focus_sessions_changed_notify ON focus_sessions;
CREATE TRIGGER trg_focus_sessions_changed_notify
  AFTER INSERT OR UPDATE OR DELETE ON focus_sessions
  FOR EACH ROW
  EXECUTE FUNCTION synap_notify_focus_session_changed();

DROP TRIGGER IF EXISTS trg_session_evaluations_changed_notify ON session_evaluations;
CREATE TRIGGER trg_session_evaluations_changed_notify
  AFTER INSERT OR UPDATE OR DELETE ON session_evaluations
  FOR EACH ROW
  EXECUTE FUNCTION synap_notify_session_ledger_changed();

-- Capability intents (0283). What a tool does is a row. The seed matches
-- ABSTRACT_VERBS. Effect stays closed: read | write | act.
CREATE TABLE IF NOT EXISTS "capability_intents" (
  "slug"       text        PRIMARY KEY,
  "effect"     text        NOT NULL,
  "statement"  text        NOT NULL,
  "synonyms"   text[]      NOT NULL DEFAULT '{}',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "capability_intents_effect_check" CHECK ("effect" IN ('read', 'write', 'act')),
  CONSTRAINT "capability_intents_slug_check" CHECK ("slug" ~ '^[a-z][a-z0-9_]{0,63}$')
);
-- 0368: the ONE input shape of an intent (JSON Schema); its seed is in 0368.
ALTER TABLE "capability_intents" ADD COLUMN IF NOT EXISTS "input_schema" jsonb;

-- Needs (0426): what a space needs filled, once, by one provider. A named
-- group of capability intents; packs declare which they fill.
CREATE TABLE IF NOT EXISTS "needs" (
  "slug"        text        PRIMARY KEY,
  "label"       text        NOT NULL,
  "description" text        NOT NULL,
  "intents"     text[]      NOT NULL DEFAULT '{}',
  "aliases"     text[]      NOT NULL DEFAULT '{}',
  "created_at"  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "needs_slug_check" CHECK ("slug" ~ '^[a-z][a-z0-9-]{0,63}$')
);

INSERT INTO "needs" ("slug", "label", "description", "intents", "aliases")
VALUES
  ('code-host', 'Code host', 'Where the code lives: repositories, branches, pull requests.',
   ARRAY['fetch_record', 'list_records', 'run_external_job'], ARRAY['git-host', 'repository']),
  ('deploy-target', 'Deploy target', 'Where a change is deployed and served.',
   ARRAY['run_external_job', 'fetch_record'], ARRAY['hosting']),
  ('gate', 'Gate', 'What checks a change before it lands: tests, typecheck, CI.',
   ARRAY['run_external_job', 'fetch_record'], ARRAY['ci']),
  ('payments', 'Payments', 'Where money is charged and recorded.',
   ARRAY['list_records', 'fetch_record'], ARRAY[]::text[]),
  ('messaging', 'Messaging', 'Where messages are sent to people outside the pod.',
   ARRAY['send_message', 'request_connection'], ARRAY['chat']),
  ('email', 'Email', 'The mailbox that sends and reads email.',
   ARRAY['send_message', 'list_records', 'fetch_record'], ARRAY['mail']),
  ('calendar', 'Calendar', 'Where meetings and events are scheduled.',
   ARRAY['schedule_event', 'list_records'], ARRAY[]::text[]),
  ('file-store', 'File store', 'Where files are kept outside the pod.',
   ARRAY['manage_file', 'fetch_record', 'list_records'], ARRAY['storage', 'drive']),
  ('media-generation', 'Media generation', 'What makes and edits images, video and audio.',
   ARRAY['generate_media', 'edit_video', 'transcribe_media'], ARRAY['media']),
  ('social-publishing', 'Social publishing', 'Where posts are published to social networks.',
   ARRAY['publish_post'], ARRAY['social']),
  ('linkedin-reach', 'LinkedIn reach', 'What finds people and reaches them on LinkedIn.',
   ARRAY['find_people', 'request_connection', 'send_message', 'enrich_entity'], ARRAY['linkedin']),
  ('analytics', 'Analytics', 'Where usage and traffic are measured.',
   ARRAY['list_records', 'fetch_record'], ARRAY[]::text[])
ON CONFLICT ("slug") DO NOTHING;

-- Compute leases (0431, 0432): one row per compute start; the TTL sweeper
-- destroys each active lease past `expires_at`, except a new pod's server
-- that registered (`kept`, 0432). Mirrors 0431 and 0432.
CREATE TABLE IF NOT EXISTS "compute_leases" (
  "id"                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"              text        NOT NULL,
  "workspace_id"         uuid,
  "agent_user_id"        text,
  "proposal_id"          uuid,
  "session_id"           uuid,
  "provision_skill_id"   uuid,
  "provision_verb"       text        NOT NULL,
  "release_verb"         text        NOT NULL,
  "connection_selector"  jsonb,
  "resource_id"          text,
  "registration_code_hash" text,
  "ttl_minutes"          integer     NOT NULL,
  "max_spend_cents"      integer     NOT NULL,
  "state"                text        NOT NULL DEFAULT 'starting',
  "expires_at"           timestamptz NOT NULL,
  "release_attempts"     integer     NOT NULL DEFAULT 0,
  "last_release_error"   text,
  "release_result"       jsonb,
  "released_at"          timestamptz,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "compute_leases_state_check"
    CHECK ("state" IN ('starting', 'active', 'released', 'not_started', 'unknown', 'kept')),
  CONSTRAINT "compute_leases_ttl_check" CHECK ("ttl_minutes" > 0),
  CONSTRAINT "compute_leases_spend_check" CHECK ("max_spend_cents" > 0)
);

-- The sweeper's read: active leases past their TTL.
CREATE INDEX IF NOT EXISTS "compute_leases_due_idx"
  ON "compute_leases" ("expires_at") WHERE "state" = 'active';
-- The ceiling's read: the day's starts.
CREATE INDEX IF NOT EXISTS "compute_leases_created_idx"
  ON "compute_leases" ("created_at");
-- A manual destroy closes the lease of the machine it names.
CREATE INDEX IF NOT EXISTS "compute_leases_resource_idx"
  ON "compute_leases" ("user_id", "resource_id") WHERE "state" = 'active';

-- Realtime room tickets (0438): a single-use, 60 s ticket for ONE document's
-- live Yjs room (sha256 only), held by a pod app's connection key or, from
-- 0470, by a signed-in Kratos session for one cell (`for_cell`,
-- `kratos_session_id`, `session_expires_at`). Mirrors 0438 + 0470.
CREATE TABLE IF NOT EXISTS "realtime_room_tickets" (
  "ticket_hash"  text        PRIMARY KEY,
  "user_id"      text        NOT NULL,
  "kind"         text        NOT NULL DEFAULT 'room',
  "document_id"  uuid,
  "access"       text        NOT NULL,
  "api_key_id"   uuid,
  "for_cell"     text,
  "kratos_session_id"  text,
  "session_expires_at" timestamptz,
  "channel_id"   uuid,
  "expires_at"   timestamptz NOT NULL,
  "consumed_at"  timestamptz,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "realtime_room_tickets_access_check"
    CHECK ("access" IN ('read', 'edit')),
  CONSTRAINT "realtime_room_tickets_holder_check"
    CHECK (
      ("api_key_id" IS NOT NULL AND "for_cell" IS NULL AND "kratos_session_id" IS NULL)
      OR ("api_key_id" IS NULL AND "kratos_session_id" IS NOT NULL
          AND ("for_cell" IS NOT NULL OR "kind" = 'presence'))
    ),
  CONSTRAINT "realtime_room_tickets_kind_check"
    CHECK (
      ("kind" = 'room' AND "document_id" IS NOT NULL AND "channel_id" IS NULL)
      OR ("kind" = 'presence' AND "document_id" IS NULL AND "for_cell" IS NULL
          AND "access" = 'read'
          AND (
            ("api_key_id" IS NULL AND "kratos_session_id" IS NOT NULL
             AND "channel_id" IS NULL)
            OR ("api_key_id" IS NOT NULL AND "kratos_session_id" IS NULL
                AND "channel_id" IS NOT NULL)
          ))
    )
);
CREATE INDEX IF NOT EXISTS "realtime_room_tickets_expires_idx"
  ON "realtime_room_tickets" ("expires_at");

-- Renderer bundles (0436): a bundle row (its defaults are the host fallback,
-- never a renderer binding) and its ONE host-module set per pod (unique on
-- `module`; the modules' FK is checked at commit). Mirrors 0436.
CREATE TABLE IF NOT EXISTS "renderer_bundles" (
  "slug"          text        PRIMARY KEY,
  "version"       text        NOT NULL,
  "set_sha256"    text        NOT NULL,
  "react_version" text        NOT NULL,
  "kit_exports"   jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "defaults"      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "source"        text        NOT NULL,
  "installed_by"  text        NOT NULL,
  "installed_at"  timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "renderer_host_modules" (
  "bundle_slug" text    NOT NULL,
  "module"      text    NOT NULL,
  "source"      text    NOT NULL,
  "sha256"      text    NOT NULL,
  "byte_length" integer NOT NULL,
  PRIMARY KEY ("bundle_slug", "module")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'renderer_host_modules_bundle_fk'
  ) THEN
    ALTER TABLE "renderer_host_modules" ADD CONSTRAINT "renderer_host_modules_bundle_fk"
      FOREIGN KEY ("bundle_slug") REFERENCES "renderer_bundles"("slug")
      ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;

-- 0503: a pod holds a host-module set per renderer pack, so 0436's one-set
-- index (a unique `module`) is gone; the primary key keeps each pack apart.
DROP INDEX IF EXISTS "renderer_host_modules_one_set";

-- Renderer pack choices (0503): which pack draws each content type
-- (`content_type` `*` = the default pack), pod-wide (scope `pod`) or, later,
-- for one person (scope `user`). A removed pack takes its choices with it.
-- Mirrors 0503.
CREATE TABLE IF NOT EXISTS "renderer_pack_choices" (
  "scope"        text        NOT NULL,
  "user_id"      text,
  "content_type" text        NOT NULL,
  "bundle_slug"  text        NOT NULL
    REFERENCES "renderer_bundles"("slug") ON DELETE CASCADE,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "renderer_pack_choices_scope_check"
    CHECK ("scope" IN ('pod', 'user')),
  CONSTRAINT "renderer_pack_choices_user_check"
    CHECK (("scope" = 'user') = ("user_id" IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS "renderer_pack_choices_one"
  ON "renderer_pack_choices" ("scope", (coalesce("user_id", '')), "content_type");

CREATE INDEX IF NOT EXISTS "renderer_pack_choices_bundle_idx"
  ON "renderer_pack_choices" ("bundle_slug");

-- Renderer bundle updates (0449): the installed definition's full digest, the
-- definitions kept for Undo (current + N-1) and what the after-sync pass
-- learned from the control plane. Mirrors 0449.
ALTER TABLE "renderer_bundles" ADD COLUMN IF NOT EXISTS "content_hash" text;

-- The part of the bundle the pod runs (0524): 'public' for the public part,
-- NULL for the full bundle. Mirrors 0524.
ALTER TABLE "renderer_bundles" ADD COLUMN IF NOT EXISTS "part" text;

CREATE TABLE IF NOT EXISTS "renderer_bundle_versions" (
  "slug"         text        NOT NULL,
  "version"      text        NOT NULL,
  "content_hash" text        NOT NULL,
  "definition"   jsonb       NOT NULL,
  "installed_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("slug", "version")
);

CREATE TABLE IF NOT EXISTS "renderer_bundle_updates" (
  "slug"                text        PRIMARY KEY,
  "latest_version"      text,
  "latest_published_at" timestamptz,
  "checked_at"          timestamptz,
  "installed_retired"   boolean     NOT NULL DEFAULT false,
  "refusal_code"        text,
  "refusal_message"     text,
  "refused_at"          timestamptz,
  "hold_version"        text,
  "hold_reason"         text,
  "hold_detail"         text,
  "held_at"             timestamptz,
  "wait_reason"         text,
  "apply_after"         timestamptz,
  "paused_at"           timestamptz,
  "updated_at"          timestamptz NOT NULL DEFAULT now()
);
-- 0481: the soak counts from the oldest version the pod has waited on.
ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "waiting_since_version" text;
ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "waiting_since_published_at" timestamptz;
-- 0493: the newest version's release notes, from the control plane's metadata read.
ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "latest_changes" jsonb;

-- Account recovery codes (0294). Pod-local one-time look-up secrets; only a
-- scrypt hash is stored. One batch per user; used_at NULL = unused.
CREATE TABLE IF NOT EXISTS "account_recovery_codes" (
  "id"         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    text        NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "code_hash"  text        NOT NULL,
  "batch_id"   uuid        NOT NULL,
  "used_at"    timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "account_recovery_codes_user_idx"
  ON "account_recovery_codes" ("user_id");

-- Backup runs (0295): one metadata row per backup / restore-drill run, written
-- by deploy/pgdata-safety.sh, read by readBackupStatus(). No secrets.
CREATE TABLE IF NOT EXISTS "backup_runs" (
  "id"                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "kind"              text        NOT NULL,
  "status"            text        NOT NULL,
  "started_at"        timestamptz NOT NULL,
  "finished_at"       timestamptz NOT NULL DEFAULT now(),
  "size_bytes"        bigint,
  "snapshot_id"       text,
  "fingerprint"       text,
  "drill_fingerprint" text,
  "detail"            text,
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "backup_runs_kind_check" CHECK ("kind" IN ('backup', 'drill', 'integrity')),
  CONSTRAINT "backup_runs_status_check" CHECK ("status" IN ('ok', 'failed', 'suspect'))
);
CREATE INDEX IF NOT EXISTS "idx_backup_runs_kind_finished_at"
  ON "backup_runs" ("kind", "finished_at" DESC);

-- Grants (0305): what ONE credential may touch (W1). The key stays the bearer;
-- a grant bounds it. NULL id sets = no narrowing; NULL expires_at = never.
CREATE TABLE IF NOT EXISTS "grants" (
  "id"                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "api_key_id"        uuid        NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
  "principal_user_id" text        NOT NULL,
  "on_behalf_of"      text        NOT NULL,
  "permissions"       text[]      NOT NULL DEFAULT '{}'::text[],
  "workspace_ids"     uuid[],
  "project_ids"       uuid[],
  "entity_ids"        uuid[],
  "expires_at"        timestamptz,
  "label"             text,
  "client_id"         text,
  "created_by"        text        NOT NULL,
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  "revoked_at"        timestamptz,
  "revoked_by"        text
);
CREATE INDEX IF NOT EXISTS "grants_api_key_idx" ON "grants" ("api_key_id");
CREATE INDEX IF NOT EXISTS "grants_on_behalf_of_idx" ON "grants" ("on_behalf_of");

-- grant roles (0307) — reusable permission lists; grants.role_id = lineage.
CREATE TABLE IF NOT EXISTS "grant_roles" (
  "id"              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 0505: the owner of a `person` role; NULL for a `pod` role (nobody owns it).
  "user_id"         text,
  "name"            text        NOT NULL,
  "description"     text        NOT NULL DEFAULT '',
  "permissions"     text[]      NOT NULL DEFAULT '{}'::text[],
  "workspace_ids"   uuid[],
  "project_ids"     uuid[],
  "entity_ids"      uuid[],
  "expires_in_days" integer,
  "never_expires"   boolean     NOT NULL DEFAULT false,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  "archived_at"     timestamptz
);
CREATE INDEX IF NOT EXISTS "grant_roles_user_idx" ON "grant_roles" ("user_id");
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "uses" text[];  -- 0363 (KEY_USES ids; NULL = the role sets no door)
-- 0505: roles are pod-wide. `scope` pod (everyone sees, pod admins edit) or
-- person (the old one-owner shape); `created_by` = who made it; active pod
-- role names are distinct.
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "scope" text NOT NULL DEFAULT 'pod';
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "created_by" text;
DO $$ BEGIN
  ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_scope_check"
    CHECK ("scope" IN ('pod', 'person'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_owner_check"
    CHECK (("scope" = 'person') = ("user_id" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "grant_roles_pod_name_uniq"
  ON "grant_roles" (lower(btrim("name")))
  WHERE "scope" = 'pod' AND "archived_at" IS NULL;
-- 0597: team roles. A role `for_people` is given to people: a seat points to
-- the live row (`team_role_id`; NULL = the system row of the seat's role).
-- `system_key` = one of the five rows every pod has (seeded by 0597 itself);
-- `base` = the member role it sits on; `acts` = its answers per act.
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "for_people" boolean NOT NULL DEFAULT false;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "system_key" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "base" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "acts" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "cannot_see" text[];
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "template_slug" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "template_key" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "came_from" text;
-- 0607: a default row's explicit edit; NULL = it holds its member role's
-- permissions as the code says (its stored copy is not read).
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "edited_at" timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS "grant_roles_system_key_uniq"
  ON "grant_roles" ("system_key");
DO $$ BEGIN
  ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_system_key_check"
    CHECK ("system_key" IS NULL OR (
      "system_key" IN ('owner', 'admin', 'editor', 'viewer', 'member')
      AND "for_people" AND "scope" = 'pod'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_base_check"
    CHECK (("for_people" AND "base" IS NOT NULL
              AND "base" IN ('owner', 'admin', 'editor', 'viewer'))
             OR (NOT "for_people" AND "base" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_came_from_check"
    CHECK ("came_from" IS NULL OR "came_from" IN ('system', 'template', 'person'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "grants" ADD COLUMN IF NOT EXISTS "role_id" uuid
  REFERENCES "grant_roles"("id") ON DELETE SET NULL;
-- 0561: lineage to a BUILT-IN role (a `GRANT_PRESETS` id); at most one of
-- role_id / preset_id.
ALTER TABLE "grants" ADD COLUMN IF NOT EXISTS "preset_id" text;
DO $$ BEGIN
  ALTER TABLE "grants" ADD CONSTRAINT "grants_one_lineage_check"
    CHECK ("role_id" IS NULL OR "preset_id" IS NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- 0597: a seat points to the live team role it holds (NULL = the system row
-- of its role).
ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "team_role_id" uuid
  REFERENCES "grant_roles"("id") ON DELETE SET NULL;
ALTER TABLE "project_members" ADD COLUMN IF NOT EXISTS "team_role_id" uuid
  REFERENCES "grant_roles"("id") ON DELETE SET NULL;
ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "team_role_id" uuid
  REFERENCES "grant_roles"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "workspace_members_team_role_idx"
  ON "workspace_members" ("team_role_id") WHERE "team_role_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "project_members_team_role_idx"
  ON "project_members" ("team_role_id") WHERE "team_role_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "pod_members_team_role_idx"
  ON "pod_members" ("team_role_id") WHERE "team_role_id" IS NOT NULL;

-- apps (0309) — a developer's application identity (App Connect v1). `public_id`
-- is the app id AND the `client_id` its grant carries; `approved_requests` is
-- written only by the `app/connect` approval executor.
CREATE TABLE IF NOT EXISTS "apps" (
  "id"                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "owner_user_id"     text        NOT NULL,
  "public_id"         text        NOT NULL UNIQUE,
  "name"              text        NOT NULL,
  "description"       text,
  "logo_url"          text,
  "mode"              text        NOT NULL DEFAULT 'specific',
  "approved_requests" jsonb,
  -- 0434: the approval in its v2 form (what + where per tier), or NULL.
  "approved_access"   jsonb,
  "metadata"          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "last_used_at"      timestamptz,
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  "revoked_at"        timestamptz,
  -- 0312: "Remove for good" — a revoked app hidden from every listing.
  "removed_at"        timestamptz,
  -- 0313: the app's own agent principal (its key is minted to it).
  "agent_user_id"     text        REFERENCES "users"("id") ON DELETE SET NULL,
  -- 0339: where a "Sign in with Synap" code may be delivered (exact match).
  "redirect_uris"     text[]      NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS "apps_owner_name_unique"
  ON "apps" ("owner_user_id", "name");
CREATE INDEX IF NOT EXISTS "apps_owner_idx" ON "apps" ("owner_user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "apps_agent_user_unique"
  ON "apps" ("agent_user_id") WHERE "agent_user_id" IS NOT NULL;
-- 0338b: a pod app connection (mode 'oauth') names its CIMD client_id. The
-- mode CHECK is 0338b's, on fresh databases too.
ALTER TABLE "apps" ADD COLUMN IF NOT EXISTS "oauth_client_id" text;
CREATE UNIQUE INDEX IF NOT EXISTS "apps_owner_oauth_client_uidx"
  ON "apps" ("owner_user_id", "oauth_client_id")
  WHERE "oauth_client_id" IS NOT NULL;

-- 0319: lifecycle columns (work model W12–W14). The columns are the truth;
-- `properties[<lifecycle slug>]` is the read projection written by moveStatus.
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "status_category" text;
ALTER TABLE "entity_facets" ADD COLUMN IF NOT EXISTS "status_category" text;
ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "is_lifecycle" boolean NOT NULL DEFAULT false;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'entities_status_category_check') THEN
    ALTER TABLE "entities" ADD CONSTRAINT "entities_status_category_check"
      CHECK ("status_category" IS NULL OR "status_category" IN ('open','active','paused','done','lost'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'entity_facets_status_category_check') THEN
    ALTER TABLE "entity_facets" ADD CONSTRAINT "entity_facets_status_category_check"
      CHECK ("status_category" IS NULL OR "status_category" IN ('open','active','paused','done','lost'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "profile_properties_one_lifecycle_uniq"
  ON "profile_properties" ("profile_id") WHERE "is_lifecycle";
CREATE INDEX IF NOT EXISTS "entities_profile_status_category_idx"
  ON "entities" ("profile_id", "status_category") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "entity_facets_profile_status_category_idx"
  ON "entity_facets" ("profile_id", "status_category") WHERE "deleted_at" IS NULL;

-- 0477: the temporal role — which date property says when a profile's records
-- happen (at | start | end | due), one per role per profile; and the safe
-- date cast the window read and the index backfill use.
ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "temporal_role" text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_properties_temporal_role_check') THEN
    ALTER TABLE "profile_properties" ADD CONSTRAINT "profile_properties_temporal_role_check"
      CHECK ("temporal_role" IS NULL OR "temporal_role" IN ('at','start','end','due'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "profile_properties_one_temporal_role_uniq"
  ON "profile_properties" ("profile_id", "temporal_role")
  WHERE "temporal_role" IS NOT NULL;
CREATE OR REPLACE FUNCTION synap_try_timestamptz(v text) RETURNS timestamptz
  LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN
    RETURN NULL;
  END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

-- 0479: the database keeps entity_property_index (trigger on entities, one
-- door synap_index_entity); one date parser; value_day for all-day dates.
CREATE OR REPLACE FUNCTION synap_try_timestamptz(v text) RETURNS timestamptz
  LANGUAGE plpgsql STABLE SET timezone TO 'UTC' AS $$
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN
    RETURN NULL;
  END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION synap_try_day(v text) RETURNS date
  LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RETURN NULL;
  END IF;
  RETURN v::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

ALTER TABLE "entity_property_index" ADD COLUMN IF NOT EXISTS "value_day" date;

CREATE OR REPLACE FUNCTION synap_property_is_indexed(p_slug text, p_value_type text, p_role text)
  RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT (p_role IS NOT NULL AND p_value_type = 'date')
      OR p_slug = ANY (ARRAY['title', 'status', 'priority', 'assignee', 'email', 'discord-handle'])
$$;

CREATE OR REPLACE FUNCTION synap_indexed_defs(p_profile uuid, p_workspace uuid)
  RETURNS TABLE (def_id uuid, slug text, value_type text)
  LANGUAGE sql STABLE AS $$
  WITH RECURSIVE chain AS (
    SELECT id, parent_profile_id, 0 AS depth FROM profiles WHERE id = p_profile
    UNION ALL
    SELECT p.id, p.parent_profile_id, c.depth + 1
      FROM profiles p JOIN chain c ON p.id = c.parent_profile_id
     WHERE c.depth < 16
  ),
  linked AS (
    SELECT pd.id AS def_id, pd.slug, pd.value_type, pp.temporal_role,
           pp.display_order, c.depth
      FROM chain c
      JOIN profile_properties pp ON pp.profile_id = c.id
      JOIN property_defs pd ON pd.id = pp.property_def_id
     WHERE pd.workspace_id IS NULL OR pd.workspace_id = p_workspace
  ),
  def_of AS (
    SELECT DISTINCT ON (slug) slug, def_id, value_type
      FROM linked
     ORDER BY slug, depth DESC, display_order, def_id
  ),
  role_of AS (
    SELECT DISTINCT ON (slug) slug, temporal_role
      FROM linked
     WHERE temporal_role IS NOT NULL
     ORDER BY slug, depth ASC, display_order, def_id
  )
  SELECT d.def_id, d.slug, d.value_type
    FROM def_of d
    LEFT JOIN role_of r ON r.slug = d.slug
   WHERE synap_property_is_indexed(d.slug, d.value_type, r.temporal_role)
$$;

CREATE OR REPLACE FUNCTION synap_index_entity(p_entity uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  e_profile uuid;
  e_workspace uuid;
  e_props jsonb;
  e_deleted timestamptz;
BEGIN
  SELECT profile_id, workspace_id, properties, deleted_at
    INTO e_profile, e_workspace, e_props, e_deleted
    FROM entities WHERE id = p_entity FOR UPDATE;
  DELETE FROM entity_property_index WHERE entity_id = p_entity;
  -- A record with no kind, a deleted one or a missing one has no rows.
  IF e_profile IS NULL OR e_deleted IS NOT NULL OR e_props IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO entity_property_index (
    entity_id, property_def_id, value_text, value_num, value_bool,
    value_ts, value_day, value_entity_id, value_jsonb)
  SELECT p_entity, d.def_id,
         CASE WHEN d.value_type IN ('string', 'entity_id')
                   AND jsonb_typeof(x.v) IN ('string', 'number', 'boolean')
              THEN x.v #>> '{}' END,
         CASE WHEN d.value_type = 'number' AND jsonb_typeof(x.v) = 'number'
              THEN (x.v #>> '{}')::numeric
              WHEN d.value_type = 'number' AND jsonb_typeof(x.v) = 'string'
                   AND (x.v #>> '{}') ~ '^\s*-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?\s*$'
              THEN trim(x.v #>> '{}')::numeric END,
         CASE WHEN d.value_type = 'boolean' AND jsonb_typeof(x.v) = 'boolean'
              THEN (x.v #>> '{}')::boolean END,
         CASE WHEN d.value_type = 'date'
              THEN synap_try_timestamptz(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'date'
              THEN synap_try_day(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'entity_id'
                   AND (x.v #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (x.v #>> '{}')::uuid END,
         CASE WHEN d.value_type NOT IN ('string', 'number', 'boolean', 'date', 'entity_id')
              THEN x.v END
    FROM synap_indexed_defs(e_profile, e_workspace) d
    CROSS JOIN LATERAL (SELECT e_props -> d.slug AS v) x
   WHERE x.v IS NOT NULL
     AND jsonb_typeof(x.v) <> 'null'
     AND (d.value_type <> 'date' OR synap_try_timestamptz(x.v #>> '{}') IS NOT NULL)
     AND (d.value_type NOT IN ('string', 'entity_id', 'number', 'boolean')
          OR jsonb_typeof(x.v) IN ('string', 'number', 'boolean'))
  ON CONFLICT (entity_id, property_def_id) DO UPDATE
     SET value_text = EXCLUDED.value_text, value_num = EXCLUDED.value_num,
         value_bool = EXCLUDED.value_bool, value_ts = EXCLUDED.value_ts,
         value_day = EXCLUDED.value_day,
         value_entity_id = EXCLUDED.value_entity_id,
         value_jsonb = EXCLUDED.value_jsonb;
END $$;

CREATE OR REPLACE FUNCTION synap_entities_keep_property_index() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM synap_index_entity(NEW.id);
  RETURN NULL;
END $$;

CREATE OR REPLACE TRIGGER entities_property_index_insert
  AFTER INSERT ON entities
  FOR EACH ROW EXECUTE FUNCTION synap_entities_keep_property_index();

CREATE OR REPLACE TRIGGER entities_property_index_update
  AFTER UPDATE OF properties, profile_id, workspace_id, deleted_at ON entities
  FOR EACH ROW
  WHEN (OLD.properties IS DISTINCT FROM NEW.properties
        OR OLD.profile_id IS DISTINCT FROM NEW.profile_id
        OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
        OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION synap_entities_keep_property_index();

-- 0492: the index keeps a long string to 2000 bytes and never fails on a
-- number that overflows (synap_index_text, synap_try_numeric).
CREATE OR REPLACE FUNCTION synap_index_text(v text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  r text;
BEGIN
  IF v IS NULL OR octet_length(v) <= 2000 THEN
    RETURN v;
  END IF;
  r := left(v, 2000);
  IF octet_length(r) > 2000 THEN
    r := left(r, (2000 * length(r)) / octet_length(r));
  END IF;
  WHILE octet_length(r) > 2000 LOOP
    r := left(r, length(r) - 1);
  END LOOP;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION synap_try_numeric(v text) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v IS NULL OR v !~ '^\s*-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?\s*$' THEN
    RETURN NULL;
  END IF;
  RETURN trim(v)::numeric;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION synap_index_entity(p_entity uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  e_profile uuid;
  e_workspace uuid;
  e_props jsonb;
  e_deleted timestamptz;
BEGIN
  SELECT profile_id, workspace_id, properties, deleted_at
    INTO e_profile, e_workspace, e_props, e_deleted
    FROM entities WHERE id = p_entity FOR UPDATE;
  DELETE FROM entity_property_index WHERE entity_id = p_entity;
  -- A record with no kind, a deleted one or a missing one has no rows.
  IF e_profile IS NULL OR e_deleted IS NOT NULL OR e_props IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO entity_property_index (
    entity_id, property_def_id, value_text, value_num, value_bool,
    value_ts, value_day, value_entity_id, value_jsonb)
  SELECT p_entity, d.def_id,
         CASE WHEN d.value_type IN ('string', 'entity_id')
                   AND jsonb_typeof(x.v) IN ('string', 'number', 'boolean')
              THEN synap_index_text(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'number'
                   AND jsonb_typeof(x.v) IN ('number', 'string')
              THEN synap_try_numeric(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'boolean' AND jsonb_typeof(x.v) = 'boolean'
              THEN (x.v #>> '{}')::boolean END,
         CASE WHEN d.value_type = 'date'
              THEN synap_try_timestamptz(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'date'
              THEN synap_try_day(x.v #>> '{}') END,
         CASE WHEN d.value_type = 'entity_id'
                   AND (x.v #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (x.v #>> '{}')::uuid END,
         CASE WHEN d.value_type NOT IN ('string', 'number', 'boolean', 'date', 'entity_id')
              THEN x.v END
    FROM synap_indexed_defs(e_profile, e_workspace) d
    CROSS JOIN LATERAL (SELECT e_props -> d.slug AS v) x
   WHERE x.v IS NOT NULL
     AND jsonb_typeof(x.v) <> 'null'
     AND (d.value_type <> 'date' OR synap_try_timestamptz(x.v #>> '{}') IS NOT NULL)
     AND (d.value_type NOT IN ('string', 'entity_id', 'number', 'boolean')
          OR jsonb_typeof(x.v) IN ('string', 'number', 'boolean'))
  ON CONFLICT (entity_id, property_def_id) DO UPDATE
     SET value_text = EXCLUDED.value_text, value_num = EXCLUDED.value_num,
         value_bool = EXCLUDED.value_bool, value_ts = EXCLUDED.value_ts,
         value_day = EXCLUDED.value_day,
         value_entity_id = EXCLUDED.value_entity_id,
         value_jsonb = EXCLUDED.value_jsonb;
END $$;



-- 0323: (profile_id, status) for the board / lifecycle.list value groups, and
-- the worker reads' focus_sessions(metadata->>'automationId') expression index.
CREATE INDEX IF NOT EXISTS "entities_profile_status_idx"
  ON "entities" ("profile_id", "status") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "entity_facets_profile_status_idx"
  ON "entity_facets" ("profile_id", "status") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS idx_focus_sessions_automation_id
  ON focus_sessions ((metadata->>'automationId'))
  WHERE (metadata->>'automationId') IS NOT NULL;
-- 0462: a person's sessions newest first, without the automation rows (the
-- agent doors' default population, `notAutomationSessionWhere`).
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_user_started_not_automation"
  ON "focus_sessions" ("user_id", "started_at" DESC, "id" DESC)
  WHERE NOT coalesce((("origin" = 'automation' OR ("metadata" #>> '{automationRunId}' IS NOT NULL or "metadata" #>> '{automationId}' IS NOT NULL)) AND "metadata" #>> '{triage,acceptedAt}' IS NULL AND "status" <> 'scheduled' AND "metadata" #>> '{kind}' IS DISTINCT FROM 'agent-proposal-package'), false);
-- 0504: the conversation a session's client key names (the conversation
-- change feed, `clientKeyConversationSql`).
CREATE INDEX IF NOT EXISTS "idx_focus_sessions_client_key_conversation"
  ON "focus_sessions" ((substr(metadata ->> 'clientKey', nullif(strpos(metadata ->> 'clientKey', '|conv:'), 0) + 6)));

-- 0324: the lifecycle transition outbox (D8) — the event a status move owes,
-- written in the move's own transaction; dispatched + retried from here.
CREATE TABLE IF NOT EXISTS "lifecycle_transition_outbox" (
  "transition_id" uuid PRIMARY KEY,
  "transition" jsonb NOT NULL,
  "emit_context" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "event_id" uuid,
  "delivered" text[] NOT NULL DEFAULT '{}'::text[],
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "claimed_until" timestamptz,
  "emitted_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "lifecycle_transition_outbox_pending_idx"
  ON "lifecycle_transition_outbox" ("created_at") WHERE "emitted_at" IS NULL;

-- 0374: the hold reads (status-flow W4) — mirrors
-- 0374_lifecycle_transition_outbox_hold_indexes.sql.
CREATE INDEX IF NOT EXISTS "lifecycle_transition_outbox_hold_moves_idx"
  ON "lifecycle_transition_outbox" (((transition -> 'hold' -> 'until' ->> 'moves')))
  WHERE (transition -> 'hold' -> 'until' ->> 'moves') IS NOT NULL;
CREATE INDEX IF NOT EXISTS "lifecycle_transition_outbox_subject_idx"
  ON "lifecycle_transition_outbox"
  ((coalesce(transition ->> 'subjectId', transition ->> 'entityId')), "created_at");

-- 0339: a pod app's rotating, single-use refresh tokens (mirrors
-- 0339_oauth_refresh_tokens.sql). Here, after `apps`, so the key is inline.
CREATE TABLE IF NOT EXISTS "oauth_refresh_tokens" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "token_hash"   text NOT NULL,
  "family_id"    uuid NOT NULL,
  "client_id"    text NOT NULL,
  "user_id"      text NOT NULL,
  "app_id"       uuid NOT NULL REFERENCES "apps"("id") ON DELETE CASCADE,
  "expires_at"   timestamp with time zone NOT NULL,
  "last_used_at" timestamp with time zone,
  "revoked_at"   timestamp with time zone,
  "replaced_by"  uuid,
  "created_at"   timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "oauth_refresh_tokens_token_hash_uidx"
  ON "oauth_refresh_tokens" ("token_hash");
CREATE INDEX IF NOT EXISTS "oauth_refresh_tokens_app_idx"
  ON "oauth_refresh_tokens" ("app_id");
CREATE INDEX IF NOT EXISTS "oauth_refresh_tokens_family_idx"
  ON "oauth_refresh_tokens" ("family_id");

-- 0340: signed-in devices of the Synap apps (mirrors 0340_person_devices.sql):
-- a device (one refresh family), its sha256-only access tokens, and a refresh
-- token owned by EXACTLY one of a pod app connection or a device.
CREATE TABLE IF NOT EXISTS "person_devices" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"        text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "client_id"      text NOT NULL,
  "label"          text,
  "user_agent"     text,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now(),
  "last_used_at"   timestamp with time zone,
  "expires_at"     timestamp with time zone NOT NULL,
  "revoked_at"     timestamp with time zone,
  "revoked_reason" text,
  "auth_time"      timestamp with time zone
);

-- When the person last really AUTHENTICATED for this device (a password,
-- passkey or Cloud login at /authorize; a step-up refreshes it, a token
-- refresh never does). Credential doors accept a device only within minutes
-- of it. ADD COLUMN too, for a pod that ran an earlier draft of this file.
ALTER TABLE "person_devices" ADD COLUMN IF NOT EXISTS "auth_time" timestamp with time zone;

-- A person's devices (the devices list, revoke-all).
CREATE INDEX IF NOT EXISTS "person_devices_user_idx"
  ON "person_devices" ("user_id");

CREATE TABLE IF NOT EXISTS "person_device_tokens" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "token_hash" text NOT NULL,
  "device_id"  uuid NOT NULL REFERENCES "person_devices"("id") ON DELETE CASCADE,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "person_device_tokens_token_hash_uidx"
  ON "person_device_tokens" ("token_hash");
CREATE INDEX IF NOT EXISTS "person_device_tokens_device_idx"
  ON "person_device_tokens" ("device_id");

ALTER TABLE "oauth_refresh_tokens" ALTER COLUMN "app_id" DROP NOT NULL;
ALTER TABLE "oauth_refresh_tokens"
  ADD COLUMN IF NOT EXISTS "device_id" uuid
  REFERENCES "person_devices"("id") ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS "oauth_refresh_tokens_device_idx"
  ON "oauth_refresh_tokens" ("device_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'oauth_refresh_tokens_one_owner_chk'
  ) THEN
    ALTER TABLE "oauth_refresh_tokens"
      ADD CONSTRAINT "oauth_refresh_tokens_one_owner_chk"
      CHECK (("app_id" IS NULL) <> ("device_id" IS NULL));
  END IF;
END $$;

-- 0342: session runners — who is attached to a session right now (one row per
-- session × client conversation holding its change-feed wait). Telemetry,
-- stamped by the wait at most once a minute; never on focus_sessions (0277's
-- trigger would wake the waiter). Mirrors 0342_session_runners.sql + 0373 (process)
-- + 0384 (state) + 0389 (model, provider) + 0497 (exit code, verdict, launcher)
-- + 0510 (run fence: epoch, fenced at / by) + 0537 (verdict reason)
-- + 0538 (who fenced it) + 0557 (the held cannot-run reason code).
CREATE TABLE IF NOT EXISTS "session_runners" (
  "session_id"      uuid        NOT NULL REFERENCES "focus_sessions"("id") ON DELETE CASCADE,
  "client_key"      text        NOT NULL,
  "user_id"         text        NOT NULL,
  "agent_user_id"   text,
  "api_key_id"      uuid,
  "harness"         text        NOT NULL,
  "conversation_id" text        NOT NULL,
  "cwd"             text,
  "machine_user_id" text,
  "process_key"        text        NOT NULL DEFAULT '',
  "process_host"       text,
  "process_started_at" timestamptz,
  "state"              text,
  "state_since"        timestamptz,
  "state_reported_at"  timestamptz,
  "model"              text,
  "provider"           text,
  "exit_code"          text,
  "verdict"            text,
  "verdict_reason"     text,
  "reason_code"        text,
  "launched_by"        text,
  "run_epoch"          integer,
  "fenced_at"          timestamptz,
  "fenced_by"          text,
  "fenced_by_user_id"  text,
  "fenced_by_agent_id" text,
  "first_seen_at"   timestamptz NOT NULL DEFAULT now(),
  "last_seen_at"    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("session_id", "client_key", "process_key")
);

CREATE INDEX IF NOT EXISTS "idx_session_runners_session_seen"
  ON "session_runners" ("session_id", "last_seen_at");
CREATE INDEX IF NOT EXISTS "idx_session_runners_client"
  ON "session_runners" ("client_key", "process_key");
CREATE INDEX IF NOT EXISTS "idx_session_runners_process"
  ON "session_runners" ("process_key");
CREATE INDEX IF NOT EXISTS "idx_session_runners_reason_code"
  ON "session_runners" ("user_id") WHERE "reason_code" IS NOT NULL;

-- 0352: proposal apply runs — one row per background attempt at applying a
-- LARGE approved proposal (progress, counts, outcome). Read through its
-- proposal only. Mirrors 0352_proposal_apply_runs.sql.
CREATE TABLE IF NOT EXISTS "proposal_apply_runs" (
  "id"                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "proposal_id"          uuid        NOT NULL REFERENCES "proposals"("id") ON DELETE CASCADE,
  "user_id"              text        NOT NULL,
  "status"               text        NOT NULL DEFAULT 'queued',
  "phase"                text,
  "total"                integer     NOT NULL DEFAULT 0,
  "done"                 integer     NOT NULL DEFAULT 0,
  "created"              integer     NOT NULL DEFAULT 0,
  "linked"               integer     NOT NULL DEFAULT 0,
  "failed"               integer     NOT NULL DEFAULT 0,
  "input"                jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "via_app"              jsonb,
  "request_workspace_id" text,
  "revision"             integer     NOT NULL DEFAULT 0,
  "job_id"               text,
  "error"                text,
  "error_class"          text,
  "result"               jsonb,
  "heartbeat_at"         timestamptz NOT NULL DEFAULT now(),
  "started_at"           timestamptz,
  "finished_at"          timestamptz,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  "updated_at"           timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_proposal_apply_runs_active"
  ON "proposal_apply_runs" ("proposal_id")
  WHERE "status" IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS "idx_proposal_apply_runs_proposal_created"
  ON "proposal_apply_runs" ("proposal_id", "created_at");

-- 0355: the space a POD-WIDE entity was filed for (mirrors
-- 0355_entities_home_workspace.sql). Set only on a pod-wide row (CHECK); the
-- read floor shares the row with that space's members.
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "home_workspace_id" uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'entities_home_workspace_id_fkey') THEN
    ALTER TABLE "entities" ADD CONSTRAINT "entities_home_workspace_id_fkey"
      FOREIGN KEY ("home_workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'entities_home_workspace_pod_wide_check') THEN
    ALTER TABLE "entities" ADD CONSTRAINT "entities_home_workspace_pod_wide_check"
      CHECK ("home_workspace_id" IS NULL OR "workspace_id" IS NULL);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "entities_home_workspace_idx"
  ON "entities" ("home_workspace_id")
  WHERE "workspace_id" IS NULL AND "home_workspace_id" IS NOT NULL;

-- 0356: box runs — a box skill's run queued in the pod and leased by the
-- person's own computer (spec snapshot, lease, heartbeat, evidence). Read
-- floor = the requester. Mirrors 0356_box_runs.sql.
CREATE TABLE IF NOT EXISTS "box_runs" (
  "id"                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "skill_id"           uuid        REFERENCES "skills"("id") ON DELETE SET NULL,
  "user_id"            text        NOT NULL,
  "agent_user_id"      text,
  "session_id"         uuid,
  "workspace_id"       uuid,
  "proposal_id"        uuid,
  "spec"               jsonb       NOT NULL,
  "parameters"         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "status"             text        NOT NULL DEFAULT 'queued',
  "attempt"            integer     NOT NULL DEFAULT 0,
  "leased_by"          text,
  "lease_id"           uuid,
  "lease_expires_at"   timestamptz,
  "last_heartbeat_at"  timestamptz,
  "stop_requested_at"  timestamptz,
  "evidence"           jsonb,
  "error"              text,
  "queued_at"          timestamptz NOT NULL DEFAULT now(),
  "leased_at"          timestamptz,
  "started_at"         timestamptz,
  "finished_at"        timestamptz,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'box_runs_status_check'
  ) THEN
    ALTER TABLE "box_runs" ADD CONSTRAINT "box_runs_status_check"
      CHECK ("status" IN ('queued', 'leased', 'running', 'done', 'failed', 'stopped'));
  END IF;
END $$;

-- The queue head, per requester (FIFO by queued_at).
CREATE INDEX IF NOT EXISTS "idx_box_runs_queue"
  ON "box_runs" ("user_id", "queued_at")
  WHERE "status" IN ('queued', 'leased');

CREATE INDEX IF NOT EXISTS "idx_box_runs_user_queued"
  ON "box_runs" ("user_id", "queued_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_box_runs_session"
  ON "box_runs" ("session_id")
  WHERE "session_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_box_runs_skill"
  ON "box_runs" ("skill_id")
  WHERE "skill_id" IS NOT NULL;

-- 0364: api usage buckets — calls per key, client, conversation, limiter
-- class and outcome, per 5 minutes. Telemetry written by the API's usage
-- middleware (one batched upsert a minute), kept 30 days. Mirrors
-- 0364_api_usage_buckets.sql.
CREATE TABLE IF NOT EXISTS "api_usage_buckets" (
  "bucket_start"    timestamptz NOT NULL,
  "api_key_id"      uuid,
  "limiter_key"     text        NOT NULL,
  "client"          text        NOT NULL,
  "conversation_id" text,
  "rl_class"        text        NOT NULL,
  "outcome"         text        NOT NULL,
  "calls"           integer     NOT NULL DEFAULT 0,
  "held_ms"         bigint      NOT NULL DEFAULT 0,
  CONSTRAINT "api_usage_buckets_dims_unique" UNIQUE NULLS NOT DISTINCT
    ("bucket_start", "api_key_id", "limiter_key", "client", "conversation_id", "rl_class", "outcome")
);

CREATE INDEX IF NOT EXISTS "idx_api_usage_buckets_key_time"
  ON "api_usage_buckets" ("api_key_id", "bucket_start");

CREATE INDEX IF NOT EXISTS "idx_api_usage_buckets_time"
  ON "api_usage_buckets" ("bucket_start");

-- 0372: inbound deliveries stored before the 200, and one key per observed
-- fact (the events hypertable cannot hold that unique index). Mirrors
-- 0372_inbound_deliveries_and_observation_keys.sql.
CREATE TABLE IF NOT EXISTS "inbound_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "subscription_id" uuid NOT NULL REFERENCES "webhook_subscriptions"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL,
  "workspace_id" uuid,
  "delivery_id" text,
  "event" text,
  "payload" jsonb NOT NULL,
  "delivered" text[] NOT NULL DEFAULT '{}'::text[],
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "claimed_until" timestamptz,
  "dispatched_at" timestamptz,
  "received_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_delivery_uq"
  ON "inbound_deliveries" ("subscription_id", "delivery_id")
  WHERE "delivery_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "inbound_deliveries_pending_idx"
  ON "inbound_deliveries" ("received_at") WHERE "dispatched_at" IS NULL;

CREATE INDEX IF NOT EXISTS "inbound_deliveries_user_idx"
  ON "inbound_deliveries" ("user_id", "received_at" DESC);

CREATE TABLE IF NOT EXISTS "observation_keys" (
  "key" text PRIMARY KEY,
  "event_id" uuid,
  "claimed_at" timestamptz NOT NULL DEFAULT now()
);

-- 0500: a row names its inbound source OR its door (`source`, e.g. 'n8n')
-- (mirrors 0500_inbound_deliveries_source.sql).
ALTER TABLE "inbound_deliveries" ALTER COLUMN "subscription_id" DROP NOT NULL;
ALTER TABLE "inbound_deliveries" ADD COLUMN IF NOT EXISTS "source" text;

DO $$
BEGIN
  ALTER TABLE "inbound_deliveries"
    ADD CONSTRAINT "inbound_deliveries_origin_ck"
    CHECK (("subscription_id" IS NULL) <> ("source" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"
  ON "inbound_deliveries" ("source", "user_id", "delivery_id")
  WHERE "subscription_id" IS NULL AND "delivery_id" IS NOT NULL;

-- 0577: what a delivery of a source that belongs to a service became (mirrors
-- 0577_inbound_source_service.sql; the source's `service` is in the webhook
-- block above).
ALTER TABLE "inbound_deliveries" ADD COLUMN IF NOT EXISTS "arrival" jsonb;

-- 0358b: document passages — a document body as recall-sized units, each with
-- its own vector, and the per-document state the revision sweep reads (mirrors
-- 0358b_document_passages.sql). Read only through the owning entity.
CREATE TABLE IF NOT EXISTS "document_passages" (
  "id"              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "document_id"     uuid        NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
  "ordinal"         integer     NOT NULL,
  "section_id"      text        NOT NULL,
  "heading_path"    text        NOT NULL DEFAULT '',
  "char_start"      integer     NOT NULL,
  "char_end"        integer     NOT NULL,
  "text"            text        NOT NULL,
  "text_hash"       text        NOT NULL,
  "source_revision" integer     NOT NULL,
  "embedding"       vector(1536) NOT NULL,
  "embedding_model" text        NOT NULL DEFAULT 'text-embedding-3-small',
  "updated_at"      timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_document_passages_document_ordinal"
  ON "document_passages" ("document_id", "ordinal");

-- HNSW index for cosine ANN search (pgvector), as on entity_vectors.
CREATE INDEX IF NOT EXISTS "document_passages_embedding_hnsw_idx"
  ON "document_passages" USING hnsw ("embedding" vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE TABLE IF NOT EXISTS "document_passage_state" (
  "document_id"     uuid        PRIMARY KEY REFERENCES "documents"("id") ON DELETE CASCADE,
  "source_revision" integer,
  "passage_count"   integer     NOT NULL DEFAULT 0,
  "failure"         text,
  "failed_at"       timestamptz,
  "updated_at"      timestamptz NOT NULL DEFAULT now()
);

-- 0617: document_block_names — the lasting names of a markdown document's
-- paragraphs. Mirrors 0617_document_block_names.sql.
CREATE TABLE IF NOT EXISTS "document_block_names" (
  "document_id"      uuid        PRIMARY KEY REFERENCES "documents"("id") ON DELETE CASCADE,
  "content_revision" integer     NOT NULL,
  "content_checksum" text        NOT NULL,
  "blocks"           jsonb       NOT NULL,
  "retired"          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "updated_at"       timestamptz NOT NULL DEFAULT now()
);

-- 0359: when we last spoke to someone (mirrors
-- 0359_entities_last_interaction_at.sql). The truth behind the
-- `properties.lastInteractionAt` projection; written only by `noteInteraction`.
ALTER TABLE "entities" ADD COLUMN IF NOT EXISTS "last_interaction_at" timestamptz;
CREATE INDEX IF NOT EXISTS "entities_profile_last_interaction_idx"
  ON "entities" ("profile_id", "last_interaction_at")
  WHERE "deleted_at" IS NULL;

-- 0376: the status watcher's episode claims (status-flow W6) — mirrors
-- 0376_status_signal_raised.sql.
CREATE TABLE IF NOT EXISTS "status_signal_raised" (
  "subject_type" text NOT NULL,
  "subject_id"   text NOT NULL,
  "signal"       text NOT NULL,
  "episode_key"  text NOT NULL,
  "raised_at"    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("subject_type", "subject_id", "signal", "episode_key")
);

-- 0386: wait episodes (status-first PR-H) — mirrors
-- 0386_status_wait_episode.sql.
CREATE TABLE IF NOT EXISTS "status_wait_episode" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "subject_type" text        NOT NULL,
  "subject_id"   text        NOT NULL,
  "facet_id"     text,
  "wait_kind"    text        NOT NULL,
  "on"           text,
  "reason"       text,
  "ref"          jsonb,
  "ref_key"      text        NOT NULL DEFAULT '',
  "opened_at"    timestamptz NOT NULL DEFAULT now(),
  "closed_at"    timestamptz,
  -- 0408: the status it waited in, and the blocker's name.
  "status"       text,
  "blocker_key"  text
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_status_wait_episode_open"
  ON "status_wait_episode" ("subject_type", "subject_id", "facet_id", "wait_kind", "ref_key")
  NULLS NOT DISTINCT
  WHERE "closed_at" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_status_wait_episode_subject"
  ON "status_wait_episode" ("subject_type", "subject_id", "opened_at");

-- 0499: waits (Waits plan W1) — one row per Wait; the one write door is
-- services/waits/waits-service.ts. Mirrors 0499_waits.sql.
CREATE TABLE IF NOT EXISTS "waits" (
  "id"               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"          text        NOT NULL,
  "workspace_id"     uuid,
  "subject_type"     text        NOT NULL,
  "subject_id"       text        NOT NULL,
  "subject_part"     text,
  "until_ref"        text        NOT NULL,
  "until_to"         text,
  "until_at"         timestamptz,
  "then"             jsonb       NOT NULL,
  "lapses_at"        timestamptz,
  "on_lapse"         jsonb,
  "since"            timestamptz NOT NULL DEFAULT now(),
  "state"            text        NOT NULL DEFAULT 'waiting',
  "settled_at"       timestamptz,
  "settled_event_id" uuid,
  "outcome_code"     text,
  "cause"            jsonb,
  "origin"           text        NOT NULL,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'waits_state_check'
  ) THEN
    ALTER TABLE "waits" ADD CONSTRAINT "waits_state_check"
      CHECK ("state" IN ('waiting', 'fired', 'lapsed', 'cancelled', 'superseded'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_waits_waiting"
  ON "waits" ("subject_type", "subject_id", "subject_part", "until_ref", "until_to", (("then"->>'kind')))
  NULLS NOT DISTINCT
  WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_until_ref"
  ON "waits" ("until_ref") WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_until_at"
  ON "waits" ("until_at") WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_lapses_at"
  ON "waits" ("lapses_at") WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_subject"
  ON "waits" ("subject_type", "subject_id");

-- 0392: the exact cause of each 5xx, keyed by the client's errorId — mirrors
-- 0392_server_faults.sql.
CREATE TABLE IF NOT EXISTS "server_faults" (
  "error_id"      text        PRIMARY KEY,
  "occurred_at"   timestamptz NOT NULL DEFAULT now(),
  "door"          text        NOT NULL,
  "method"        text,
  "path"          text,
  "status"        integer     NOT NULL,
  "user_id"       text,
  "agent_user_id" text,
  "error_name"    text        NOT NULL,
  "message"       text        NOT NULL,
  "stack"         text,
  "causes"        jsonb       NOT NULL DEFAULT '[]'::jsonb
);

CREATE INDEX IF NOT EXISTS "idx_server_faults_occurred_at"
  ON "server_faults" ("occurred_at");

-- 0398: proof of presence (challenges, device keys) — mirrors 0398_presence.sql.
CREATE TABLE IF NOT EXISTS "presence_challenges" (
  "id"            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"       text        NOT NULL,
  "subject"       text        NOT NULL,
  "nonce"         text        NOT NULL,
  "expires_at"    timestamptz NOT NULL,
  "consumed_at"   timestamptz,
  "method"        text,
  "device_key_id" uuid,
  "created_at"    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "presence_challenges_user_subject_idx"
  ON "presence_challenges" ("user_id", "subject");

-- 0401: a passkey-change grant redeemed by Kratos' settings guard — mirrors 0401_presence_redeemed.sql.
ALTER TABLE "presence_challenges"
  ADD COLUMN IF NOT EXISTS "redeemed_at" timestamptz;

CREATE TABLE IF NOT EXISTS "presence_device_keys" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"      text        NOT NULL,
  "label"        text        NOT NULL,
  "public_key"   text        NOT NULL,
  "last_used_at" timestamptz,
  "revoked_at"   timestamptz,
  "created_at"   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "presence_device_keys_user_idx"
  ON "presence_device_keys" ("user_id");

-- 0405: proof of presence, the recovery ladder (2FA app, typed-code failures,
-- recovery requests, disowned passkeys) — mirrors 0405_presence_recovery.sql.
CREATE TABLE IF NOT EXISTS "presence_totp_factors" (
  "id"             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"        text        NOT NULL,
  "label"          text        NOT NULL,
  "secret"         text        NOT NULL,
  "confirmed_at"   timestamptz,
  "last_used_step" bigint,
  "revoked_at"     timestamptz,
  "created_at"     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "presence_totp_factors_user_idx"
  ON "presence_totp_factors" ("user_id");

CREATE TABLE IF NOT EXISTS "presence_proof_failures" (
  "id"         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    text        NOT NULL,
  "method"     text        NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "presence_proof_failures_user_idx"
  ON "presence_proof_failures" ("user_id", "created_at");

CREATE TABLE IF NOT EXISTS "presence_recovery_requests" (
  "id"           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"      text        NOT NULL,
  "status"       text        NOT NULL DEFAULT 'pending',
  "requested_at" timestamptz NOT NULL DEFAULT now(),
  "matures_at"   timestamptz NOT NULL,
  "cancelled_at" timestamptz,
  "completed_at" timestamptz,
  CONSTRAINT "presence_recovery_requests_status_check"
    CHECK ("status" IN ('pending', 'cancelled', 'completed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "presence_recovery_requests_one_pending"
  ON "presence_recovery_requests" ("user_id") WHERE "status" = 'pending';

CREATE TABLE IF NOT EXISTS "presence_disowned_passkeys" (
  "user_id"             text        NOT NULL,
  "credential_id"       text        NOT NULL,
  "recovery_request_id" uuid        NOT NULL,
  "disowned_at"         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "credential_id")
);

-- 0412: proof of presence, "Add this device" (device-link requests; the
-- session a passkey-change grant is bound to) — mirrors 0412_presence_device_links.sql.
CREATE TABLE IF NOT EXISTS "presence_device_links" (
  "id"                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"           text        NOT NULL,
  "kind"              text        NOT NULL,
  "label"             text        NOT NULL,
  "requester_session" text        NOT NULL,
  "key_fingerprint"   text,
  "match_number"      text        NOT NULL,
  "choices"           text[]      NOT NULL,
  "status"            text        NOT NULL DEFAULT 'pending',
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  "expires_at"        timestamptz NOT NULL,
  "decided_at"        timestamptz,
  "approved_method"   text,
  "redeemed_at"       timestamptz,
  CONSTRAINT "presence_device_links_kind_check"
    CHECK ("kind" IN ('passkey', 'device_key')),
  CONSTRAINT "presence_device_links_status_check"
    CHECK ("status" IN ('pending', 'approved', 'declined', 'redeemed', 'replaced'))
);

CREATE INDEX IF NOT EXISTS "presence_device_links_user_idx"
  ON "presence_device_links" ("user_id", "created_at");

CREATE UNIQUE INDEX IF NOT EXISTS "presence_device_links_one_pending"
  ON "presence_device_links" ("user_id") WHERE "status" = 'pending';

ALTER TABLE "presence_challenges"
  ADD COLUMN IF NOT EXISTS "grant_session" text;

-- 0409: installations — capabilities installed on the person's own computers,
-- of kind service or tool (installations, installation_bindings, host_jobs).
-- Read floor = the owner. Mirrors 0409_installations.sql; 0426 retired
-- intent_defaults and widened installation_bindings to a space's need binding.
CREATE TABLE IF NOT EXISTS "installations" (
  "id"                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"            text        NOT NULL,
  "workspace_id"       uuid,
  "kind"               text        NOT NULL,
  "capability_id"      uuid        REFERENCES "capabilities"("id") ON DELETE SET NULL,
  "capability_key"     text        NOT NULL,
  "capability_version" text,
  "upstream_version"   text,
  "machine_user_id"    text        NOT NULL,
  "agent_user_id"      text,
  "api_key_id"         uuid        REFERENCES "api_keys"("id") ON DELETE SET NULL,
  "proposal_id"        uuid,
  "manifest"           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "digests"            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "desired_state"      text        NOT NULL DEFAULT 'installed',
  "desired_version"    text,
  "approved_at"        timestamptz,
  "approved_by"        text,
  "status"             text        NOT NULL DEFAULT 'planned',
  "status_detail"      text,
  "observed_version"   text,
  "observed_os"        text,
  "observed_arch"      text,
  "health"             jsonb,
  "verified_at"        timestamptz,
  "last_report_at"     timestamptz,
  "installed_at"       timestamptz,
  "removed_at"         timestamptz,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'installations_status_check'
  ) THEN
    ALTER TABLE "installations" ADD CONSTRAINT "installations_status_check"
      CHECK ("status" IN ('planned', 'installing', 'installed', 'updating', 'removing', 'removed', 'failed'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'installations_kind_check'
  ) THEN
    ALTER TABLE "installations" ADD CONSTRAINT "installations_kind_check"
      CHECK ("kind" IN ('service', 'tool'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'installations_desired_state_check'
  ) THEN
    ALTER TABLE "installations" ADD CONSTRAINT "installations_desired_state_check"
      CHECK ("desired_state" IN ('installed', 'removed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_installations_user"
  ON "installations" ("user_id", "created_at" DESC);

-- ONE live installation per (computer, capability): a reinstall writes a new
-- row once the old one is removed, so history is kept. Also serves "what runs
-- on this computer" (Installed here, revokeMachine's cascade).
CREATE UNIQUE INDEX IF NOT EXISTS "uq_installations_live_per_machine"
  ON "installations" ("machine_user_id", "capability_key")
  WHERE "status" <> 'removed';

CREATE INDEX IF NOT EXISTS "idx_installations_capability"
  ON "installations" ("capability_id")
  WHERE "capability_id" IS NOT NULL;

-- 0478: what the person entered for this tool on this computer, checked
-- against the manifest's settings declaration; `{}` when it declares none.
ALTER TABLE "installations" ADD COLUMN IF NOT EXISTS "settings" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "installations" ADD COLUMN IF NOT EXISTS "locations" jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS "installation_bindings" (
  "id"                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "installation_id"        uuid        NOT NULL REFERENCES "installations"("id") ON DELETE CASCADE,
  "user_id"                text        NOT NULL,
  "workspace_id"           uuid,
  "need_key"               text        NOT NULL,
  "intent"                 text        NOT NULL,
  "provider_capability_id" uuid        REFERENCES "capabilities"("id") ON DELETE SET NULL,
  "agent_user_id"          text,
  "api_key_id"             uuid        REFERENCES "api_keys"("id") ON DELETE SET NULL,
  "handle"                 jsonb,
  "url"                    text,
  "state"                  text        NOT NULL DEFAULT 'pending',
  "auth_requested"         text,
  "auth_applied"           text,
  "public"                 boolean     NOT NULL DEFAULT false,
  "expires_at"             timestamptz,
  "checked_at"             timestamptz,
  "detail"                 text,
  "revoked_at"             timestamptz,
  "created_at"             timestamptz NOT NULL DEFAULT now(),
  "updated_at"             timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'installation_bindings_state_check'
  ) THEN
    ALTER TABLE "installation_bindings" ADD CONSTRAINT "installation_bindings_state_check"
      CHECK ("state" IN ('pending', 'live', 'degraded', 'revoked', 'failed'));
  END IF;
END $$;

-- No UNIQUE on (installation, need): a rebind holds the old binding live
-- until the new one is.
CREATE INDEX IF NOT EXISTS "idx_installation_bindings_need"
  ON "installation_bindings" ("installation_id", "need_key");

CREATE INDEX IF NOT EXISTS "idx_installation_bindings_provider"
  ON "installation_bindings" ("provider_capability_id")
  WHERE "provider_capability_id" IS NOT NULL;

-- 0426: a row with NO installation is a space's need binding (D3): the space,
-- the need slug in need_key, the provider. One live binding per (space, need).
ALTER TABLE "installation_bindings" ALTER COLUMN "installation_id" DROP NOT NULL;
ALTER TABLE "installation_bindings" ALTER COLUMN "intent" DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'installation_bindings_scope_check'
  ) THEN
    ALTER TABLE "installation_bindings" ADD CONSTRAINT "installation_bindings_scope_check"
      CHECK (
        ("installation_id" IS NOT NULL AND "intent" IS NOT NULL)
        OR ("installation_id" IS NULL AND "workspace_id" IS NOT NULL)
      );
  END IF;
END $$;

-- 0426: who chose the provider (person | automatic).
ALTER TABLE "installation_bindings" ADD COLUMN IF NOT EXISTS "origin" text NOT NULL DEFAULT 'person';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'installation_bindings_origin_check'
  ) THEN
    ALTER TABLE "installation_bindings" ADD CONSTRAINT "installation_bindings_origin_check"
      CHECK ("origin" IN ('person', 'automatic'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_installation_bindings_space_need"
  ON "installation_bindings" ("workspace_id", "need_key")
  WHERE "installation_id" IS NULL AND "state" <> 'revoked';

CREATE TABLE IF NOT EXISTS "host_jobs" (
  "id"                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "kind"               text        NOT NULL,
  "installation_id"    uuid        NOT NULL REFERENCES "installations"("id") ON DELETE CASCADE,
  "binding_id"         uuid        REFERENCES "installation_bindings"("id") ON DELETE SET NULL,
  "skill_id"           uuid        REFERENCES "skills"("id") ON DELETE SET NULL,
  "user_id"            text        NOT NULL,
  "machine_user_id"    text        NOT NULL,
  "agent_user_id"      text,
  "session_id"         uuid,
  "workspace_id"       uuid,
  "proposal_id"        uuid,
  "spec"               jsonb       NOT NULL,
  "parameters"         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "status"             text        NOT NULL DEFAULT 'queued',
  "attempt"            integer     NOT NULL DEFAULT 0,
  "leased_by"          text,
  "lease_id"           uuid,
  "lease_expires_at"   timestamptz,
  "last_heartbeat_at"  timestamptz,
  "stop_requested_at"  timestamptz,
  "logs_requested_at"  timestamptz,
  "log"                jsonb,
  "log_received_at"    timestamptz,
  "evidence"           jsonb,
  "error"              text,
  "queued_at"          timestamptz NOT NULL DEFAULT now(),
  "leased_at"          timestamptz,
  "started_at"         timestamptz,
  "finished_at"        timestamptz,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'host_jobs_kind_check'
  ) THEN
    ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_kind_check"
      CHECK ("kind" IN ('install', 'remove', 'update', 'verify', 'provider_op', 'verb'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'host_jobs_status_check'
  ) THEN
    ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_status_check"
      CHECK ("status" IN ('queued', 'leased', 'running', 'done', 'failed', 'stopped'));
  END IF;
END $$;

-- The queue head, per computer (FIFO by queued_at): a computer leases only
-- the jobs of installations on itself.
CREATE INDEX IF NOT EXISTS "idx_host_jobs_queue"
  ON "host_jobs" ("machine_user_id", "queued_at")
  WHERE "status" IN ('queued', 'leased');

CREATE INDEX IF NOT EXISTS "idx_host_jobs_installation"
  ON "host_jobs" ("installation_id", "queued_at" DESC);

-- At most ONE open LIFECYCLE job per installation (the pod-side reconciler
-- queues the next one only once this one settles): a sleeping laptop holds one
-- queued check, never a pile. Hosted verb runs (`verb`) queue beside it (0415).
CREATE UNIQUE INDEX IF NOT EXISTS "uq_host_jobs_one_open_lifecycle_per_installation"
  ON "host_jobs" ("installation_id")
  WHERE "status" IN ('queued', 'leased', 'running') AND "kind" <> 'verb';

CREATE INDEX IF NOT EXISTS "idx_host_jobs_user_queued"
  ON "host_jobs" ("user_id", "queued_at" DESC);

-- 0498: an agent added from pod admin (`agent_add`) is a host job with no
-- installation; the computer collects its key once (`key_collected_at`); one
-- open add per agent.
ALTER TABLE "host_jobs" ALTER COLUMN "installation_id" DROP NOT NULL;
ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "key_collected_at" timestamptz;
ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "collected_key_id" uuid;
ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_kind_check";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_kind_check"
  CHECK ("kind" IN ('install', 'remove', 'update', 'verify', 'provider_op', 'verb', 'agent_add'));
ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_installation_required";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_installation_required"
  CHECK ("installation_id" IS NOT NULL OR "kind" = 'agent_add');
CREATE UNIQUE INDEX IF NOT EXISTS "uq_host_jobs_one_open_agent_add"
  ON "host_jobs" (("spec" ->> 'agentUserId'))
  WHERE "kind" = 'agent_add' AND "status" IN ('queued', 'leased', 'running');
-- 0511: the Synap CLI updated from pod admin (`cli_update`) is a host job
-- with no installation; one open update per computer.
ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_kind_check";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_kind_check"
  CHECK ("kind" IN ('install', 'remove', 'update', 'verify', 'provider_op', 'verb', 'agent_add', 'cli_update'));
ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_installation_required";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_installation_required"
  CHECK ("installation_id" IS NOT NULL OR "kind" IN ('agent_add', 'cli_update'));
CREATE UNIQUE INDEX IF NOT EXISTS "uq_host_jobs_one_open_cli_update"
  ON "host_jobs" ("machine_user_id")
  WHERE "kind" = 'cli_update' AND "status" IN ('queued', 'leased', 'running');

-- A person's relay files and a computer's folder checks (0486).
CREATE INDEX IF NOT EXISTS "idx_host_jobs_relay_file"
  ON "host_jobs" ("user_id", "queued_at")
  WHERE ("spec" ->> 'relayFile') IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_host_jobs_builtin"
  ON "host_jobs" ("machine_user_id", "finished_at")
  WHERE ("spec" ->> 'builtin') IS NOT NULL;

-- intent_defaults (0409): retired by 0426 (no code declares it); dropped by a
-- later contract-step migration once 0426 has shipped (forward-only).
CREATE TABLE IF NOT EXISTS "intent_defaults" (
  "id"                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"                text        NOT NULL,
  "workspace_id"           uuid,
  "intent"                 text        NOT NULL,
  "constraints_hash"       text        NOT NULL DEFAULT '',
  "constraints"            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "provider_capability_id" uuid        NOT NULL REFERENCES "capabilities"("id") ON DELETE CASCADE,
  "created_at"             timestamptz NOT NULL DEFAULT now(),
  "updated_at"             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "intent_defaults_scope_unique" UNIQUE NULLS NOT DISTINCT
    ("user_id", "workspace_id", "intent", "constraints_hash")
);

-- `public` is never a remembered choice (addendum §7 rule 1): refuse
-- constraints whose `auth` is, lists, or allows (anyOf) `public`.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'intent_defaults_never_public_check'
  ) THEN
    ALTER TABLE "intent_defaults" ADD CONSTRAINT "intent_defaults_never_public_check"
      CHECK (
        NOT coalesce(("constraints" -> 'auth') ? 'public', false)
        AND NOT coalesce(("constraints" -> 'auth' -> 'anyOf') ? 'public', false)
      );
  END IF;
END $$;

-- 0447: the declared machines' status CHECKs (same block as the migration).
DO $$
DECLARE
  spec record;
  stray text;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('automations', 'automations_status_check',
       ARRAY['draft', 'active', 'paused', 'error', 'archived']),
      ('automation_runs', 'automation_runs_status_check',
       ARRAY['running', 'completed', 'failed', 'cancelled', 'skipped', 'blocked_by_policy', 'waiting_on_you']),
      ('playbooks', 'playbooks_status_check',
       ARRAY['draft', 'active', 'paused', 'archived']),
      ('session_stage_runs', 'session_stage_runs_status_check',
       ARRAY['running', 'waiting_tools', 'waiting_child', 'waiting_start', 'unreached', 'done', 'failed', 'cancelled'])
    ) AS t(tbl, con, allowed)
  LOOP
    CONTINUE WHEN to_regclass(spec.tbl) IS NULL;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conname = spec.con AND conrelid = to_regclass(spec.tbl)
    );
    -- NOT VALID first (a short lock), then VALIDATE (no write lock while it
    -- scans) when no row holds a stray word.
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I CHECK ("status" = ANY (%L::text[])) NOT VALID',
      spec.tbl, spec.con, spec.allowed
    );
    EXECUTE format(
      'SELECT string_agg(DISTINCT "status", '', '') FROM %I WHERE "status" <> ALL ($1)',
      spec.tbl
    ) INTO stray USING spec.allowed;
    IF stray IS NULL THEN
      EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', spec.tbl, spec.con);
    ELSE
      RAISE NOTICE '0447: % holds undeclared status values (%); % added NOT VALID',
        spec.tbl, stray, spec.con;
    END IF;
  END LOOP;
END $$;

-- Devices (0461): the devices registry, one row per
-- device; a computer with a runner keeps its `users` principal as its key.
-- `compute_leases.device_id` links a provisioned cloud server. Mirrors 0461
-- (the backfill lives only in the migration: a fresh pod has no computer).
CREATE TABLE IF NOT EXISTS "devices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "owner_user_id" text NOT NULL,
  "workspace_id" uuid,
  "belongs_to" text NOT NULL DEFAULT 'person',
  "kind" text NOT NULL,
  "name" text NOT NULL,
  "parent_device_id" uuid,
  "principal_user_id" text,
  "connection" jsonb NOT NULL DEFAULT '{"mode":"manual"}'::jsonb,
  "manifest" jsonb,
  "capability_reports" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "labels" text[] NOT NULL DEFAULT '{}'::text[],
  "last_report_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "retired_at" timestamp with time zone,
  CONSTRAINT "devices_kind_check"
    CHECK ("kind" ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT "devices_belongs_to_check"
    CHECK ("belongs_to" IN ('person', 'agent', 'shared')),
  CONSTRAINT "devices_connection_mode_check"
    CHECK ("connection"->>'mode' IN ('agent', 'bridge', 'provider', 'manual')),
  CONSTRAINT "devices_name_check"
    CHECK (length(btrim("name")) BETWEEN 1 AND 200),
  CONSTRAINT "devices_not_own_parent_check"
    CHECK ("parent_device_id" IS NULL OR "parent_device_id" <> "id")
);

DO $$ BEGIN
  ALTER TABLE "devices" ADD CONSTRAINT "devices_parent_fk"
    FOREIGN KEY ("parent_device_id") REFERENCES "devices"("id")
    ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "devices" ADD CONSTRAINT "devices_principal_fk"
    FOREIGN KEY ("principal_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- One device per principal, ever (a retired one keeps it: a reconnect
-- revives the same device, never a twin).
CREATE UNIQUE INDEX IF NOT EXISTS "devices_principal_uidx"
  ON "devices" ("principal_user_id") WHERE "principal_user_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "devices_owner_idx"
  ON "devices" ("owner_user_id");

CREATE INDEX IF NOT EXISTS "devices_workspace_idx"
  ON "devices" ("workspace_id") WHERE "workspace_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "devices_parent_idx"
  ON "devices" ("parent_device_id") WHERE "parent_device_id" IS NOT NULL;

ALTER TABLE "compute_leases" ADD COLUMN IF NOT EXISTS "device_id" uuid;

DO $$ BEGIN
  ALTER TABLE "compute_leases" ADD CONSTRAINT "compute_leases_device_fk"
    FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 0465: Access P3 — what a key was refused (one row per key and permission
-- set), and the ONE open request per key that widens it in place.
CREATE TABLE IF NOT EXISTS "access_refusals" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "api_key_id"      uuid NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
  "user_id"         text NOT NULL,
  "permissions"     text[] NOT NULL,
  "permissions_key" text NOT NULL,
  "door"            text NOT NULL,
  "count"           integer NOT NULL DEFAULT 1,
  "first_seen_at"   timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at"    timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "access_refusals_key_set_uidx"
  ON "access_refusals" ("api_key_id", "permissions_key");
CREATE INDEX IF NOT EXISTS "access_refusals_user_seen_idx"
  ON "access_refusals" ("user_id", "last_seen_at");
-- 0484: the session the latest refusal was made in (a run reads its own).
ALTER TABLE "access_refusals" ADD COLUMN IF NOT EXISTS "last_session_id" uuid;
CREATE INDEX IF NOT EXISTS "access_refusals_session_idx"
  ON "access_refusals" ("last_session_id") WHERE "last_session_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "access_requests" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "api_key_id"         uuid NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
  "user_id"            text NOT NULL,
  "permissions"        text[] NOT NULL DEFAULT '{}'::text[],
  "reason"             text,
  "filed_by"           text NOT NULL DEFAULT 'refusal',
  "status"             text NOT NULL DEFAULT 'open',
  "decided_by_user_id" text,
  "decided_at"         timestamp with time zone,
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "access_requests_open_key_uidx"
  ON "access_requests" ("api_key_id") WHERE "status" = 'open';
CREATE INDEX IF NOT EXISTS "access_requests_status_idx"
  ON "access_requests" ("status", "updated_at");

-- 0469: agent duties — what an agent is for, chosen from a catalog. The
-- official rows and the backfill of values already held are 0469's (it runs
-- after the baseline on a new pod); the baseline only carries the table.
CREATE TABLE IF NOT EXISTS "agent_duties" (
  "id"                 uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"               text    NOT NULL,
  "label"              text    NOT NULL,
  "sentence"           text,
  "skills"             jsonb   NOT NULL DEFAULT '[]',
  "write_mode"         text,
  "worker"             boolean NOT NULL DEFAULT false,
  "source"             text    NOT NULL DEFAULT 'pod',
  "created_by_user_id" text,
  "metadata"           jsonb   NOT NULL DEFAULT '{}',
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_duties_slug_unique"
  ON "agent_duties" ("slug");

-- 0471: personalities, slice 1 (design 880e6ec7, decision 5c657b30): a stored
-- way Synap AI works, picked on a chat turn. The four lenses are seeded by
-- 0471 itself (it runs on a fresh pod too: it is not in the legacy list above).
CREATE TABLE IF NOT EXISTS "personalities" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"               text NOT NULL,
  "name"               text NOT NULL,
  "icon"               text,
  "description"        text,
  "instructions"       text NOT NULL DEFAULT '',
  "skills"             text[] NOT NULL DEFAULT '{}'::text[],
  "context_refs"       jsonb NOT NULL DEFAULT '[]'::jsonb,
  "tool_emphasis"      text[] NOT NULL DEFAULT '{}'::text[],
  "model_tier"         text,
  "scope"              text NOT NULL DEFAULT 'person',
  "owner_user_id"      text,
  "origin"             text NOT NULL DEFAULT 'person',
  "updated_by_user_id" text,
  "archived_at"        timestamp with time zone,
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now(),
  -- 0506: what a duty carried (duties merged into personalities).
  "write_mode"         text,
  "worker"             boolean NOT NULL DEFAULT false,
  "metadata"           jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT "personalities_write_mode_check"
    CHECK ("write_mode" IS NULL
        OR "write_mode" IN ('ask-first', 'create-with-undo')),
  CONSTRAINT "personalities_scope_check"
    CHECK ("scope" IN ('pod', 'person')),
  CONSTRAINT "personalities_owner_check"
    CHECK (("scope" = 'pod' AND "owner_user_id" IS NULL)
        OR ("scope" = 'person' AND "owner_user_id" IS NOT NULL)),
  CONSTRAINT "personalities_origin_check"
    CHECK ("origin" IN ('system', 'person', 'package')),
  CONSTRAINT "personalities_model_tier_check"
    CHECK ("model_tier" IS NULL
        OR "model_tier" IN ('free', 'balanced', 'advanced', 'complex')),
  CONSTRAINT "personalities_slug_check"
    CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{0,62}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS "personalities_pod_slug_uidx"
  ON "personalities" ("slug") WHERE "scope" = 'pod';
CREATE UNIQUE INDEX IF NOT EXISTS "personalities_person_slug_uidx"
  ON "personalities" ("owner_user_id", "slug") WHERE "scope" = 'person';
CREATE INDEX IF NOT EXISTS "personalities_owner_idx"
  ON "personalities" ("owner_user_id");

-- 0506: personalities, one object. What an agent CAN ALSO BE (its default is
-- `users.agent_role`, the default personality's slug). The official
-- personalities, the merge of duties and the foreign keys are 0506's (it runs
-- after the baseline on a new pod); the baseline only carries the table.
CREATE TABLE IF NOT EXISTS "agent_personalities" (
  "agent_user_id"    text NOT NULL,
  "personality_id"   uuid NOT NULL,
  "added_by_user_id" text,
  "created_at"       timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("agent_user_id", "personality_id")
);

CREATE INDEX IF NOT EXISTS "agent_personalities_personality_idx"
  ON "agent_personalities" ("personality_id");

-- 0476: pod health snapshots — one stored reading per health metric per tick
-- (plan 8e355eba, W1). Written by the health tick, read by diagnose
-- `work` / `reactions`.
CREATE TABLE IF NOT EXISTS "health_snapshots" (
  "id"          uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  "metric_key"  text             NOT NULL,
  "section"     text             NOT NULL,
  "value"       double precision,
  "numerator"   bigint,
  "denominator" bigint,
  "exact"       boolean          NOT NULL DEFAULT true,
  "mark"        text             NOT NULL,
  "reason"      text             NOT NULL,
  "detail"      jsonb            NOT NULL DEFAULT '{}',
  "at"          timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "health_snapshots_mark_check"
    CHECK ("mark" IN ('ok', 'attention', 'degraded', 'neutral'))
);

CREATE INDEX IF NOT EXISTS "health_snapshots_key_at_idx"
  ON "health_snapshots" ("metric_key", "at" DESC);
CREATE INDEX IF NOT EXISTS "health_snapshots_at_idx"
  ON "health_snapshots" ("at");

-- 0502: event_outbox (durable-events plan E2) — one row per fact a door
-- owes; the door is oweEvent (@synap/events). Mirrors 0502_event_outbox.sql.
CREATE TABLE IF NOT EXISTS "event_outbox" (
  "id" uuid PRIMARY KEY,
  "seq" bigserial NOT NULL,
  "type" text NOT NULL,
  "subject_key" text NOT NULL,
  "payload" jsonb NOT NULL,
  "user_id" text NOT NULL,
  "workspace_id" uuid,
  "cause" jsonb,
  "dedupe_key" text,
  "event_id" uuid,
  "delivered" text[] NOT NULL DEFAULT '{}'::text[],
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "claimed_until" timestamptz,
  "emitted_at" timestamptz,
  "parked_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_outbox_dedupe_uq"
  ON "event_outbox" ("dedupe_key") WHERE "dedupe_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_pending_idx"
  ON "event_outbox" ("created_at")
  WHERE "emitted_at" IS NULL AND "parked_at" IS NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_subject_idx"
  ON "event_outbox" ("subject_key", "seq")
  WHERE "emitted_at" IS NULL AND "parked_at" IS NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_emitted_idx"
  ON "event_outbox" ("emitted_at") WHERE "emitted_at" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "event_outbox_parked_idx"
  ON "event_outbox" ("parked_at") WHERE "parked_at" IS NOT NULL;

-- 0548: the events log's projections (design 4bf699b6, L1): the newest
-- snapshot per repo and the newest activity per session, POINTERS to their
-- event, written by triggers on `events` (0548 creates the functions and the
-- triggers, and backfills). Mirrors 0548_event_projections.sql's tables.
CREATE TABLE IF NOT EXISTS "repo_state" (
  "repo"          text        NOT NULL,
  "user_id"       text        NOT NULL,
  "workspace_key" text        NOT NULL DEFAULT '',
  "session_key"   text        NOT NULL DEFAULT '',
  "event_id"      uuid        NOT NULL,
  "event_at"      timestamptz NOT NULL,
  PRIMARY KEY ("repo", "user_id", "workspace_key", "session_key")
);

CREATE TABLE IF NOT EXISTS "session_activity" (
  "session_id"    uuid        NOT NULL,
  "user_id"       text        NOT NULL,
  "workspace_key" text        NOT NULL DEFAULT '',
  "subject_key"   text        NOT NULL DEFAULT '',
  "event_id"      uuid        NOT NULL,
  "event_at"      timestamptz NOT NULL,
  PRIMARY KEY ("session_id", "user_id", "workspace_key", "subject_key")
);

-- 0550: the needs-you agent clock's events terms per session (design
-- 4bf699b6, P3), written by triggers on `events` (0550 creates the functions
-- and the triggers, and backfills). Mirrors 0550_session_agent_clock.sql's table.
CREATE TABLE IF NOT EXISTS "session_agent_clock" (
  "session_id" uuid        PRIMARY KEY,
  "write_at"   timestamptz NOT NULL,
  "work_at"    timestamptz
);

-- NOTE: the baseline keeps the 0556 shape on purpose. 0556 runs on fresh pods
-- after the baseline and its ON CONFLICT (subject_type, subject_id) needs that
-- two-column key; a four-column key here (0558's) would break it. 0558 then
-- reshapes the table.
-- 0556: when each subject last entered its status, a pointer to its newest
-- transition event, written by a trigger on `events` (0556 creates the
-- functions and the triggers, and backfills). Mirrors
-- 0556_subject_entered_status.sql's table.
CREATE TABLE IF NOT EXISTS "subject_entered_status" (
  "subject_type" text        NOT NULL,
  "subject_id"   text        NOT NULL,
  "event_id"     uuid        NOT NULL,
  "entered_at"   timestamptz NOT NULL,
  PRIMARY KEY ("subject_type", "subject_id")
);

-- 0528: a pod has exactly one owner. A BEFORE trigger (a partial unique index
-- cannot see `workspaces.system_slug`; ordinary spaces may have several
-- owners) refuses a second `owner` row in the `pod-admin` system space.
-- Ownership moves only through the transfer (demote, then seat). Same body
-- as migration 0528; it reads `system_slug` through to_jsonb because this
-- file runs before 0039 adds that column on a fresh pod.
CREATE OR REPLACE FUNCTION synap_guard_pod_admin_one_owner()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.role = 'owner' AND EXISTS (
    SELECT 1 FROM workspaces w
     WHERE w.id = NEW.workspace_id
       AND to_jsonb(w) ->> 'system_slug' = 'pod-admin'
  ) THEN
    PERFORM pg_advisory_xact_lock(hashtext('synap:pod-admin-one-owner'));
    IF EXISTS (
      SELECT 1 FROM workspace_members m
       WHERE m.workspace_id = NEW.workspace_id
         AND m.role = 'owner'
         AND m.id IS DISTINCT FROM NEW.id
    ) THEN
      RAISE EXCEPTION
        'pod-admin: a pod has exactly one owner; move ownership with the transfer, never a second owner row (workspace %)',
        NEW.workspace_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Guarded by to_regclass: the migration tests run slices of this file on a
-- partial schema with no workspace_members table (as the status-check block
-- above does).
DO $$
BEGIN
  IF to_regclass('workspace_members') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_pod_admin_one_owner ON workspace_members;
    CREATE TRIGGER trg_pod_admin_one_owner
      BEFORE INSERT OR UPDATE OF role, workspace_id ON workspace_members
      FOR EACH ROW
      WHEN (NEW.role = 'owner')
      EXECUTE FUNCTION synap_guard_pod_admin_one_owner();
  END IF;
END $$;

-- 0532: scheduled_job_runs, the run ledger of the scheduled pg-boss jobs (one
-- row per queue, written by @synap/jobs work-policy.ts). Mirrors
-- 0532_scheduled_job_runs.sql.
CREATE TABLE IF NOT EXISTS "scheduled_job_runs" (
  "queue" text PRIMARY KEY,
  "last_success_at" timestamptz,
  "last_failure_at" timestamptz,
  "consecutive_failures" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

-- 0531: write_receipts — a guarded write's claim and first answer, replayed
-- to a retry (Hub Idempotency-Key, MCP write tools). Mirrors
-- 0531_write_receipts.sql.
CREATE TABLE IF NOT EXISTS "write_receipts" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "principal"       text NOT NULL,
  "door"            text NOT NULL,
  "key"             text NOT NULL,
  "request_hash"    text NOT NULL,
  "status"          text NOT NULL DEFAULT 'writing',
  "response_status" integer,
  "response_body"   text,
  "content_type"    text,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "completed_at"    timestamptz,
  -- 0543: the operation a `pending` answer names, and when a content-keyed
  -- write's stored answer reached its caller.
  "operation_id"    uuid,
  "delivered_at"    timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS "write_receipts_claim_uq"
  ON "write_receipts" ("principal", "door", "key", "request_hash");

CREATE INDEX IF NOT EXISTS "write_receipts_created_at_idx"
  ON "write_receipts" ("created_at");

CREATE UNIQUE INDEX IF NOT EXISTS "write_receipts_operation_uq"
  ON "write_receipts" ("operation_id")
  WHERE "operation_id" IS NOT NULL;

-- 0547: connection_sync_state — one person's sync run state and intake rules
-- per tool x kind x connection, off the shared provider tool row (finding
-- b2c546a4). Mirrors 0547_connection_sync_state.sql (its data move is a no-op
-- on a fresh pod).
CREATE TABLE IF NOT EXISTS "connection_sync_state" (
  "tool_id"       uuid NOT NULL,
  "kind"          text NOT NULL,
  "connection_id" uuid NOT NULL,
  "state"         jsonb,
  "intake"        jsonb,
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "connection_sync_state_pk" PRIMARY KEY ("tool_id", "kind", "connection_id")
);

CREATE INDEX IF NOT EXISTS "connection_sync_state_connection_idx"
  ON "connection_sync_state" ("connection_id");

-- The connection's foreign key, guarded by to_regclass: the migration tests run
-- slices of the baseline on a partial schema with no secrets table.
DO $$
BEGIN
  IF to_regclass('secrets') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'connection_sync_state_connection_id_secrets_id_fk'
  ) THEN
    ALTER TABLE "connection_sync_state"
      ADD CONSTRAINT "connection_sync_state_connection_id_secrets_id_fk"
      FOREIGN KEY ("connection_id") REFERENCES "secrets"("id") ON DELETE CASCADE;
  END IF;
END $$;

-- 0551: the property role's semantic half — which property is a kind's
-- amount, reference, title or identifier (the temporal roles stay in
-- `temporal_role`, `status` is `is_lifecycle`), one per role per profile.
-- Mirrors 0551_property_semantic_role.sql. Guarded by to_regclass: the
-- migration tests run slices of this file on a bare database that has no
-- `profile_properties`.
DO $$
BEGIN
  IF to_regclass('profile_properties') IS NOT NULL THEN
    ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "semantic_role" text;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_properties_semantic_role_check') THEN
      ALTER TABLE "profile_properties" ADD CONSTRAINT "profile_properties_semantic_role_check"
        CHECK ("semantic_role" IS NULL OR "semantic_role" IN ('amount','reference','title','identifier'));
    END IF;
    CREATE UNIQUE INDEX IF NOT EXISTS "profile_properties_one_semantic_role_uniq"
      ON "profile_properties" ("profile_id", "semantic_role")
      WHERE "semantic_role" IS NOT NULL;
  END IF;
END $$;

-- 0564: when the pod last served its standing rules to an agent that connects
-- (K2 W1), one row per agent and channel. Mirrors 0564_agent_standing_served.sql's
-- table; its channel check and its foreign key to `users` are 0564's (it runs
-- after the baseline on a new pod).
CREATE TABLE IF NOT EXISTS "agent_standing_served" (
  "agent_user_id" text NOT NULL,
  "channel"       text NOT NULL,
  "version"       text NOT NULL,
  "served_at"     timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("agent_user_id", "channel")
);

-- 0568: needs-you as one table (lane C). Mirrors 0568_needs_you_items.sql.
CREATE TABLE IF NOT EXISTS "needs_you_items" (
  "attention_key"   text        PRIMARY KEY,
  "user_id"         text        NOT NULL,
  "kind"            text        NOT NULL,
  "group_key"       text,
  "session_id"      uuid,
  "workspace_id"    text,
  "project_id"      uuid,
  "track_id"        uuid,
  "subject_type"    text,
  "subject_id"      text,
  "title"           text        NOT NULL,
  "why"             text,
  "action"          jsonb,
  "signal"          jsonb       NOT NULL,
  "needs_you_class" text        NOT NULL,
  "priority"        integer,
  "occurred_at"     timestamptz NOT NULL,
  "opened_fact_id"  uuid,
  "settled_at"      timestamptz,
  "settled_fact_id" uuid,
  "projected_at"    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_needs_you_items_open_user"
  ON "needs_you_items" ("user_id") WHERE "settled_at" IS NULL;
CREATE INDEX IF NOT EXISTS "idx_needs_you_items_session"
  ON "needs_you_items" ("session_id");
CREATE INDEX IF NOT EXISTS "idx_needs_you_items_open_group"
  ON "needs_you_items" ("user_id", "group_key") WHERE "settled_at" IS NULL;

-- 0569: the cross-session cause of an item. Mirrors
-- 0569_needs_you_items_cause_key.sql.
ALTER TABLE "needs_you_items" ADD COLUMN IF NOT EXISTS "cause_key" text;

CREATE INDEX IF NOT EXISTS "idx_needs_you_items_open_cause"
  ON "needs_you_items" ("user_id", "cause_key")
  WHERE "settled_at" IS NULL AND "cause_key" IS NOT NULL;

-- 0570: perf report — Postgres statement intervals and MCP tool timings the
-- pod measures itself (perf.report). Mirrors 0570_perf_report.sql.
CREATE TABLE IF NOT EXISTS "perf_statement_baseline" (
  "id"          text        PRIMARY KEY DEFAULT 'statements' CHECK ("id" = 'statements'),
  "taken_at"    timestamptz NOT NULL,
  "stats_reset" timestamptz,
  "counters"    jsonb       NOT NULL
);

CREATE TABLE IF NOT EXISTS "perf_intervals" (
  "id"               uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  "started_at"       timestamptz      NOT NULL,
  "ended_at"         timestamptz      NOT NULL,
  "status"           text             NOT NULL CHECK ("status" IN ('measured', 'unavailable')),
  "reason"           text,
  "total_exec_ms"    double precision,
  "total_plan_ms"    double precision,
  "total_calls"      bigint,
  "statements"       integer,
  "reset_statements" integer
);

CREATE INDEX IF NOT EXISTS "perf_intervals_ended_at_idx"
  ON "perf_intervals" ("ended_at");

CREATE TABLE IF NOT EXISTS "perf_interval_statements" (
  "interval_id" uuid             NOT NULL REFERENCES "perf_intervals"("id") ON DELETE CASCADE,
  "queryid"     text             NOT NULL,
  "calls"       bigint           NOT NULL,
  "exec_ms"     double precision NOT NULL,
  "plan_ms"     double precision NOT NULL DEFAULT 0,
  CONSTRAINT "perf_interval_statements_pk" PRIMARY KEY ("interval_id", "queryid")
);

CREATE TABLE IF NOT EXISTS "perf_tool_buckets" (
  "bucket_start" timestamptz NOT NULL,
  "tool"         text        NOT NULL,
  "calls"        integer     NOT NULL DEFAULT 0,
  "failures"     integer     NOT NULL DEFAULT 0,
  "total_ms"     bigint      NOT NULL DEFAULT 0,
  "max_ms"       integer     NOT NULL DEFAULT 0,
  CONSTRAINT "perf_tool_buckets_pk" PRIMARY KEY ("bucket_start", "tool")
);

-- 0572: what stopped a session. Mirrors 0572_session_blocks.sql.
CREATE TABLE IF NOT EXISTS "session_blocks" (
  "id"             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "session_id"     uuid        NOT NULL,
  "block_key"      text        NOT NULL,
  "what"           text        NOT NULL,
  "why"            jsonb       NOT NULL,
  "fix"            jsonb,
  "lifted_by"      text        NOT NULL,
  "agent_user_id"  text,
  "opened_at"      timestamptz NOT NULL DEFAULT now(),
  "opened_fact_id" uuid,
  "lifted_at"      timestamptz,
  "lifted_cause"   text,
  "lifted_fact_id" uuid
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_session_blocks_open"
  ON "session_blocks" ("session_id", "block_key") WHERE "lifted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "idx_session_blocks_session"
  ON "session_blocks" ("session_id");

-- 0574: code_host_landings — the space each of a person's GitHub installations
-- brings its facts into (Sources, slice BE5). Mirrors 0574_code_host_landings.sql.
CREATE TABLE IF NOT EXISTS "code_host_landings" (
  "user_id"         text NOT NULL,
  "installation_id" text NOT NULL,
  "workspace_id"    uuid NOT NULL,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "code_host_landings_pk" PRIMARY KEY ("user_id", "installation_id")
);

CREATE INDEX IF NOT EXISTS "code_host_landings_workspace_idx"
  ON "code_host_landings" ("workspace_id");

-- Guarded by to_regclass: the migration tests run slices of this file on a
-- partial schema with no workspaces table.
DO $$
BEGIN
  IF to_regclass('workspaces') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'code_host_landings_workspace_id_workspaces_id_fk'
  ) THEN
    ALTER TABLE "code_host_landings"
      ADD CONSTRAINT "code_host_landings_workspace_id_workspaces_id_fk"
      FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;
  END IF;
END $$;

-- 0595: hands_off_windows — a person's time-boxed window in which the pod
-- answers their deploy approvals. Mirrors 0595_hands_off_windows.sql.
CREATE TABLE IF NOT EXISTS "hands_off_windows" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    text NOT NULL,
  "actions"    text[] NOT NULL,
  "repos"      text[] NOT NULL,
  "opened_at"  timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "ended_at"   timestamptz,
  CONSTRAINT "hands_off_windows_length_check"
    CHECK ("expires_at" > "opened_at"
       AND "expires_at" <= "opened_at" + interval '168 hours'),
  CONSTRAINT "hands_off_windows_scope_check"
    CHECK (cardinality("actions") > 0
       AND "actions" <@ ARRAY['merge','publish','deploy']::text[]
       AND cardinality("repos") > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_hands_off_windows_open"
  ON "hands_off_windows" ("user_id") WHERE "ended_at" IS NULL;
