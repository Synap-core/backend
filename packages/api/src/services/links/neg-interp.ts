import { db, relations, drizzleSql } from "@synap/database";
export const countAll = () =>
  db.execute(drizzleSql`select count(*) from ${relations} r`);
