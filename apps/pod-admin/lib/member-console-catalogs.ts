/**
 * The word catalogs a MEMBER reads on the member console: Home, Requests
 * (Review), History, Settings › Review (`MEMBER_CONSOLE_PATHS` in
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

/** Paths relative to `apps/pod-admin/`. */
export const MEMBER_CONSOLE_CATALOGS: readonly string[] = [
  "app/(admin)/home/_lib/copy.ts",
  "app/(admin)/review/_lib/copy.ts",
  "app/(admin)/review/_lib/drawer-copy.ts",
  "app/(admin)/history/_lib/copy.ts",
  "app/(admin)/settings/review/_lib/copy.ts",
  "app/(admin)/settings/review/_lib/appearance-copy.ts",
  "app/_lib/request/copy.ts",
  "app/_lib/receipt/copy.ts",
  "app/_lib/approval-progress/copy.ts",
  "app/proposal/[id]/copy.ts",
  "app/open/copy.ts",
  // The invited member's setup.
  "app/welcome/_lib/copy.ts",
  // "Keep your access", drawn on `/welcome` for a member (and on `/start/access`).
  "app/_lib/keep-access/copy.ts",
  // "Connect your AI", the tile grid: drawn on `/welcome` for a member.
  "app/_lib/connect-agent/copy.ts",
  // The changes waiting on an object, decided on its `/open` page.
  "app/_lib/object/proposed/copy.ts",
  // The "Details" disclosure (`advanced-panel.tsx`), on Home and Requests.
  "app/_lib/object/details-copy.ts",
  // The rate-limit sentence every page shows (`lib/kratos-flow`).
  "lib/copy.ts",
];

/**
 * The folders whose catalogs a member reads: a catalog declared in one of
 * them (`export const en`) must be in the list above, so a new one is
 * scanned from the day it is written.
 */
export const MEMBER_CONSOLE_CATALOG_ROOTS: readonly string[] = [
  "app/(admin)/home",
  "app/(admin)/review",
  "app/(admin)/history",
  "app/(admin)/settings/review",
  "app/proposal",
  "app/open",
  "app/welcome",
  "app/_lib/keep-access",
  "app/_lib/connect-agent",
  "app/_lib/request",
  "app/_lib/object/proposed",
];
