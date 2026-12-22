/**
 * The words a person reads when a door refused or failed (P2 slice 7): the
 * pod's own sentence when it is one (`readableError`: one short plain
 * sentence, never a zod dump, SQL or a stack), else the catalog's "try again".
 * A raw `error.message` is a detail, never the headline (i18n.md §8). The
 * tripwire `no-raw-error-words` holds every screen to it. `fallback` is a
 * sentence that says what failed, for a place with no title of its own.
 */
import { readableError } from "../../lib/format";
import { appT } from "./copy";

export function personError(err: unknown, fallback?: string): string {
  const message =
    err && typeof err === "object" && "message" in err
      ? (err as { message?: unknown }).message
      : null;
  return (
    readableError(typeof message === "string" ? message : null) ??
    fallback ??
    appT()("error.tryAgain")
  );
}
