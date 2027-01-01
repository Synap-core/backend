/**
 * MAY THIS KEY'S GRANT CHANGE THIS RECORD? Asked by `matchVerdicts`: an agent
 * changes a matched record only when its person may AND its key's grant
 * allows it. The grant grammar is read in `@synap/api`, which registers the
 * answer here; a grant with no registered check THROWS.
 *
 * The check is a pure question: it records no refusal and files no request.
 */
import type { KeyGrant } from "./request-write-context.js";

export interface GrantChangeRow {
  id: string;
  /** The record's kind slug. */
  kind: string | null;
  workspaceId: string | null;
  /** Its projects; `null` when it has none or no scope of the grant asks. */
  projectIds: readonly string[] | null;
}

export type GrantChangeCheck = (
  grant: KeyGrant,
  row: GrantChangeRow
) => boolean;

let check: GrantChangeCheck | undefined;

export function registerGrantChangeCheck(registered: GrantChangeCheck): void {
  check = registered;
}

export class NoGrantChangeCheckError extends Error {
  constructor() {
    super(
      "No grant change check is registered in this process: a match under a key's grant cannot be judged"
    );
    this.name = "NoGrantChangeCheckError";
  }
}

export function grantChangeCheck(): GrantChangeCheck {
  if (!check) throw new NoGrantChangeCheckError();
  return check;
}
