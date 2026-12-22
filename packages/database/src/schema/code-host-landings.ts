/**
 * Code-host landings (0560): where one person's GitHub installation brings
 * its facts, the space they chose on the GitHub account page in pod admin
 * (Sources, slice BE5).
 *
 * The installation itself lives on the Control Plane (its verified code-host
 * record, `services/github/code-host.ts`); the pod keeps only this choice,
 * one row per person × installation. No row = no space chosen yet ("Choose a
 * space"). Written only by `setCodeHostLanding`
 * (`packages/api/src/services/github/code-host-landing.ts`), which checks the
 * installation is the caller's and that they can write in the space; read by
 * `connectors.sources` to fill the row's `workspaceId`.
 *
 * Owner-floored AND workspace-lensed (`access/registry.ts`, rule
 * `workspaceOwned`): a space the person can no longer see is not their
 * landing any more, so the page asks again.
 */

import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

export const codeHostLandings = pgTable(
  "code_host_landings",
  {
    /** The person (`users.id`). */
    userId: text("user_id").notNull(),
    /** The GitHub App installation id, as the Control Plane names it. */
    installationId: text("installation_id").notNull(),
    /** The space the installation's facts land in. */
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({
      name: "code_host_landings_pk",
      columns: [t.userId, t.installationId],
    }),
    workspaceIdx: index("code_host_landings_workspace_idx").on(t.workspaceId),
  })
);

export type CodeHostLanding = typeof codeHostLandings.$inferSelect;
