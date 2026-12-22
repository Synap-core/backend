import { db, relations, eq } from "@synap/database";
export const readOne = (id: string) =>
  db.select().from(relations).where(eq(relations.id, id));
