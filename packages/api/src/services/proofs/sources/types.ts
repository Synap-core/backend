import type { PodReceiptVerdict } from "../../../utils/pod-identity.js";
import type { RemoteFetchFailure } from "../../media-copy/remote-fetch.js";
import type { Statement, StatementSubject } from "../statement.js";

export type SourceAnswer =
  | ({ ok: true; verdict: PodReceiptVerdict } & Pick<
      Statement,
      "claim" | "validUntil"
    >)
  | { ok: false; reason: RemoteFetchFailure | "not_understood" };

/** A public source this pod can ask about one identifier. */
export interface FactSource {
  id: string;
  factType: string;
  /** Who publishes the fact. */
  claimedBy: string;
  /** Whether this is an identifier it can be asked about, well formed. */
  accepts(subject: StatementSubject): boolean;
  /** Ask it. A failed read is an answer with `ok: false`, never "not found". */
  ask(subject: StatementSubject, at: Date): Promise<SourceAnswer>;
}
