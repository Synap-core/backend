-- 0478 — An installation's settings (founder decision 8023c577, 4 Dec 2026;
-- design a634cc30 §2): what the person entered for this tool on this
-- computer (which apps to record, which folder to store in), checked against
-- the capability's `settings` declaration (`@synap-core/types/capability-manifest`
-- `resolveSettings`) when it is asked for, kept with the manifest snapshot it
-- was checked against, changed only by an approved `update`, and leased to
-- the computer with every lifecycle job (`installation.settings`).
--
-- Never a secret: a credential is a capability param and lives in the vault.
-- `{}` = it declares none (every row before this migration).
--
-- Numbered 0478: open PRs hold 0474 (#1570) and 0477 (#1577).
--
-- Re-runnable: IF NOT EXISTS.

ALTER TABLE "installations"
  ADD COLUMN IF NOT EXISTS "settings" jsonb NOT NULL DEFAULT '{}'::jsonb;
