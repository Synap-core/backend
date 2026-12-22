/**
 * The words a person reads when a door refused or failed (P2 slice 7): the
 * pod's own sentence when it is one (`readableError`: one short plain
 * sentence, never a zod dump, SQL or a stack), else the catalog's "try again".
 * A raw `error.message` is a detail, never the headline (i18n.md §8). The
 * tripwire `no-raw-error-words` holds the connect, key and consent screens to
 * it.
 */
import { readableError } from "../../lib/format";
import { appT } from "./copy";

export function personError(err: unknown): string {
  const message =
    err && typeof err === "object" && "message" in err
      ? (err as { message?: unknown }).message
      : null;
  return (
    readableError(typeof message === "string" ? message : null) ??
    appT()("error.tryAgain")
  );
}
