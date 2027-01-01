/**
 * The empty marks (`target_vouched_by`, 0621) of rows written before the
 * column. Their answer is read from the row's creator, its space and that
 * space's owners (`shared-key-target.ts`), so it is written down before one of
 * these changes: once at a start, and by the door that moves a row.
 *
 * Safe to run again and beside other writers: only an empty mark is written,
 * and one made from a row that has changed since does not hold.
 */
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  type PodRoleReadConn,
} from "@synap/database";
import { mcpServers, tools } from "@synap/database/schema";
import { standingMark } from "./shared-key-target.js";

type Conn = PodRoleReadConn & Pick<typeof db, "select" | "update">;

/**
 * Write down the answer of the rows whose mark is empty: these, or every one
 * (a key may be shared later than its row was written).
 */
export async function fillEmptyMarks(
  conn: Conn,
  ids?: { tools: readonly string[]; servers: readonly string[] }
): Promise<void> {
  const toolRows = await conn
    .select()
    .from(tools)
    .where(
      and(
        ids ? inArray(tools.id, [...ids.tools]) : undefined,
        isNull(tools.targetVouchedBy)
      )
    );
  for (const row of toolRows)
    await conn
      .update(tools)
      .set({ targetVouchedBy: await standingMark(conn, row) })
      .where(and(eq(tools.id, row.id), isNull(tools.targetVouchedBy)));
  const serverRows = await conn
    .select()
    .from(mcpServers)
    .where(
      and(
        ids ? inArray(mcpServers.id, [...ids.servers]) : undefined,
        isNull(mcpServers.targetVouchedBy)
      )
    );
  for (const row of serverRows)
    await conn
      .update(mcpServers)
      .set({ targetVouchedBy: await standingMark(conn, row) })
      .where(
        and(eq(mcpServers.id, row.id), isNull(mcpServers.targetVouchedBy))
      );
}
