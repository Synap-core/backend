/**
 * The word catalogs a MEMBER reads on the member console: Home, Requests
 * (Review), History, Settings › How I review (`MEMBER_CONSOLE_PATHS` in
 * `route-policy.ts`), plus `/proposal/<id>` and `/open/…`, the two receiver
 * pages a member lands on from a link. Each file exports `en` and `fr`
 * (`@synap-core/types/i18n` catalogs).
 *
 * `member-console-words.test.ts` scans every value of every catalog listed
 * here for the words a member must not read (founder, 29 Nov 2026: members
 * get plain words; the vocabulary door holds them: `@synap-core/types/vocabulary`).
 * A new catalog under a member route fails that test until it is listed here.
 * Data only: nothing at runtime imports this file.
 */

/**
 * Every page a member may open, with the folders (or files) its own words
 * are declared in. `[]`: it declares none of its own. `"unscanned"`: a page
 * members had before 29 Dec 2026 whose words this scan has never covered;
 * the list may only shrink.
 */
export const MEMBER_ROUTE_CATALOGS: Readonly<
  Record<string, readonly string[] | "unscanned">
> = {
  "/home": ["app/(admin)/home", "app/_lib/projects-home/copy.ts"],
  "/review": ["app/(admin)/review", "app/_lib/request"],
  "/history": ["app/(admin)/history"],
  "/settings/review": ["app/(admin)/settings/review"],
  "/interfaces": ["app/(admin)/interfaces"],
  "/interfaces/apps": ["app/(admin)/interfaces"],
  "/views": ["app/(admin)/display/_lib/copy.ts", "app/(admin)/display/views"],
  "/building-blocks": [],
  "/building-blocks/cells": [
    "app/(admin)/display/_lib/copy.ts",
    "app/(admin)/display/blocks/cells",
  ],
  "/building-blocks/cells/[key]": ["app/(admin)/display/blocks/cells"],
  "/building-blocks/in-use": ["app/(admin)/display/_lib/copy.ts"],
  "/building-blocks/renderers": ["app/(admin)/display/blocks/renderers"],
  "/data": ["app/(admin)/data"],
  "/entities": ["app/(admin)/entities/copy.ts"],
  "/agents": ["app/(admin)/agents"],
  "/marketplace": ["app/(admin)/marketplace/_lib"],
  "/marketplace/[slug]": ["app/(admin)/marketplace/_lib"],
  "/marketplace/updates/[slug]": "unscanned",
  "/my-connections": ["app/(admin)/my-connections"],
  "/my-devices": [],
  "/my-devices/[id]": [],
  "/my-notifications": [],
  "/my-vault": ["app/(admin)/my-vault"],
  "/my-vault/[id]": ["app/(admin)/my-vault"],
  "/accounts": ["app/(admin)/accounts"],
  "/accounts/connect": [],
  "/apps/[publicId]": ["app/apps"],
  // The command bar alone.
  "/desktop/palette": [],
  "/settings/security": ["app/(admin)/settings/security/two-factor-copy.ts"],
  "/settings/language": ["app/(admin)/settings/language/display-copy.ts"],
  "/settings/security/passkeys": [],
  "/proposal/[id]": ["app/proposal"],
  "/open/[type]": ["app/open"],
  "/open/[type]/[id]": ["app/open", "app/_lib/object/proposed"],
  "/welcome": ["app/welcome", "app/_lib/keep-access", "app/_lib/connect-agent"],
  "/access/requests/[id]": "unscanned",
  "/approve-agent/[keyId]": "unscanned",
  "/approve-agents": "unscanned",
  "/automations": "unscanned",
  "/connect": "unscanned",
  "/connection-requests/[requestId]": "unscanned",
  "/connection-requests/error": "unscanned",
  "/connection-requests/new": "unscanned",
  "/device": "unscanned",
  "/documents": "unscanned",
  "/keys/requests/[id]": "unscanned",
  "/knowhow/rules": "unscanned",
  "/knowhow/skills": "unscanned",
  "/link-cloud": "unscanned",
  "/members": "unscanned",
  "/oauth/consent": "unscanned",
  "/pages": "unscanned",
  "/processes": "unscanned",
  "/projects": "unscanned",
  "/shared/[shareId]": "unscanned",
  "/sources": "unscanned",
  "/sources/[connectionId]": "unscanned",
  "/sources/add": "unscanned",
  "/tools": "unscanned",
  "/workspaces": "unscanned",
  "/workspaces/[id]/updates/[slug]": "unscanned",
};

/** Words a member reads that no page folder above owns. */
const SHARED_CATALOGS: readonly string[] = [
  // The invited member's setup, the changes waiting on an object, the
  // "Details" disclosure and the rate-limit sentence every page shows.
  "app/_lib/object/details-copy.ts",
  "app/_lib/receipt/copy.ts",
  "app/_lib/approval-progress/copy.ts",
  "lib/copy.ts",
];

/** Paths relative to `apps/pod-admin/`. */
export const MEMBER_CONSOLE_CATALOGS: readonly string[] = [
  "app/(admin)/home/_lib/copy.ts",
  "app/(admin)/review/_lib/copy.ts",
  "app/(admin)/review/_lib/drawer-copy.ts",
  "app/(admin)/history/_lib/copy.ts",
  "app/(admin)/settings/review/_lib/copy.ts",
  "app/(admin)/settings/language/display-copy.ts",
  "app/_lib/request/copy.ts",
  "app/_lib/receipt/copy.ts",
  "app/_lib/approval-progress/copy.ts",
  "app/proposal/[id]/copy.ts",
  "app/open/copy.ts",
  "app/welcome/_lib/copy.ts",
  "app/_lib/keep-access/copy.ts",
  "app/_lib/connect-agent/copy.ts",
  "app/_lib/object/proposed/copy.ts",
  "app/_lib/object/details-copy.ts",
  "lib/copy.ts",
  "app/_lib/projects-home/copy.ts",
  "app/(admin)/interfaces/_lib/copy.ts",
  "app/(admin)/data/_lib/copy.ts",
  "app/(admin)/entities/copy.ts",
  "app/(admin)/agents/_lib/copy.ts",
  "app/(admin)/display/_lib/copy.ts",
  "app/(admin)/display/blocks/cells/_lib/copy.ts",
  "app/(admin)/display/blocks/renderers/copy.ts",
  "app/(admin)/display/views/_lib/copy.ts",
  "app/(admin)/marketplace/_lib/copy.ts",
  "app/(admin)/marketplace/_lib/install-copy.ts",
  "app/(admin)/marketplace/_lib/sources-copy.ts",
  "app/(admin)/my-connections/_lib/copy.ts",
  "app/(admin)/my-vault/_lib/copy.ts",
  "app/(admin)/accounts/_lib/copy.ts",
  "app/apps/_lib/copy.ts",
  "app/(admin)/settings/security/two-factor-copy.ts",
];

/**
 * Where the catalogs above live: every `export const en` under one of these
 * must be listed, so a new one is scanned from the day it is written.
 */
export const MEMBER_CONSOLE_CATALOG_ROOTS: readonly string[] = [
  ...new Set([
    ...Object.values(MEMBER_ROUTE_CATALOGS).flatMap((roots) =>
      roots === "unscanned" ? [] : roots
    ),
    ...SHARED_CATALOGS,
  ]),
];
