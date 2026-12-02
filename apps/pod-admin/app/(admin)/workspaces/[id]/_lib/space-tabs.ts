/**
 * The space page's tabs, in order. The FIRST is the default (`UrlTabs`
 * encodes it by omitting `?tab=`): the space's map (plan d6587451, wave 3),
 * so `/workspaces/<id>` and `/open/workspace/<id>` open on it, and every
 * tab the page had before stays reachable after it.
 */
export const SPACE_TABS = [
  "map",
  "overview",
  "members",
  "api-keys",
  "connections",
  "governance",
] as const;
