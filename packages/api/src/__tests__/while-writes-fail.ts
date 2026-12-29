/**
 * A database that goes away halfway: while `run` runs, every insert or update
 * of `table` (only the rows matching `when`, a condition on `new`) fails.
 */
type Client = { exec: (sql: string) => Promise<unknown> } | null;

export async function whileWritesFail<T>(
  client: Client,
  table: string,
  run: () => Promise<T>,
  when?: string
): Promise<T> {
  await client!.exec(
    `create or replace function fail_write() returns trigger language plpgsql as
       $$ begin raise exception 'Connection terminated unexpectedly'; end $$;
     create trigger fail_write before insert or update on "${table}"
       for each row ${when ? `when (${when})` : ""} execute function fail_write();`
  );
  try {
    return await run();
  } finally {
    await client!.exec(`drop trigger fail_write on "${table}"`);
  }
}
