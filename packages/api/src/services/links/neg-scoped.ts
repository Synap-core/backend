import { relations } from "@synap/database";
import { scopedDb, type AccessContext } from "../../access/index.js";
export const readAll = (access: AccessContext) =>
  scopedDb(access).findMany<typeof relations.$inferSelect>(relations, {
    limit: 1,
  });
