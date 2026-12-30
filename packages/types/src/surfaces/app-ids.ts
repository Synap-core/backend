/**
 * The app ids the old desktop app (`browser/`) opens for `{kind: "app"}`: its
 * manifest's ids and the retired ones it still follows (`APP_ID_ALIASES`). The
 * pod refuses an id nobody knows. A copy, not enforced against that repo: it
 * takes no new app (maintenance only). Its developer app is left out: the generic
 * backend names no domain, so an AI cannot open that one from here.
 */
export const OLD_DESKTOP_APP_IDS: readonly string[] = [
  "pod-home",
  "inbox",
  "dashboard",
  "browser",
  "settings",
  "terminal",
  "whiteboard",
  "data",
  "activity",
  "surfaces",
  "calendar",
  "files",
  "chat",
  "brandLibrary",
  "marketplace",
  "crm",
  "content",
  "connected",
  "playbooks",
  "sessions",
  "work-map",
  "projects",
  "governance",
  "roleConstellation",
  "navigator",
  "vault",
  "import",
  "cellStudio",
  // Retired ids it redirects.
  "views",
  "channels",
  "proposals",
  "reactions",
  "build",
  "contentOs",
  "contentStudio",
  "automations",
  "rules",
  "processors",
  "capabilities",
  "library",
];
