import { db, drizzleSql } from "@synap/database";
export const countRaw = () =>
  db.execute(
    drizzleSql`SELECT count(*) FROM relations r WHERE r.type = ${"x"}`
  );
