// NEGATIVE CONTROL (never merged): one planted violation per changed tripwire.
/* eslint-disable */
// automation-principal A + C
export const a = (automation: { agentUserId: string }) => automation.agentUserId;
export const c = { approvedByUserId: "x" };
// ask-one-door: a second caller of the writer, an unallowed person slot, an undeclared door
export const d = () => blockExpectedOutput(1, 2);
export const e = { owner: "human" };
export const f = () => fileAskList(1, 2, { door: "negctl_door" });
// cell-versions: insert, update, live pointer
export const g = (db: any) => db.insert(widgetDefinitionVersions).values({});
export const h = (db: any) => db.update(widgetDefinitionVersions).set({});
export const i = { liveVersion: 3 };
// session-terminal: a raw terminal stamp, and a dynamic stamp with no proof
export const j = (db: any) => db.update(focusSessions).set({ status: "closed" });
export const k = (x: string) => {
  const set: Partial<typeof focusSessions.$inferInsert> = {};
  set.status = x;
  return set;
};
// template-apply: a door calling the core without the finisher
export const l = () => createWorkspaceFromDefinition({});
// one-page-reader: an Open Graph key outside web-read/
export const m = "og:title";
