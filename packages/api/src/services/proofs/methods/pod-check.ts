import {
  PodIdentityError,
  verifyOwnPodReceipt,
} from "../../../utils/pod-identity.js";
import type { MethodAnswer, ProofMethod } from "./types.js";

const MAX_RECEIPT_CHARS = 4096;

const FAILURES = {
  malformed: { result: "unknown", reason: "malformed" },
  other_key: { result: "unknown", reason: "key_not_found" },
  other_issuer: { result: "unknown", reason: "issuer_changed" },
  bad_signature: { result: "invalid", reason: "bad_signature" },
} as const satisfies Record<string, MethodAnswer>;

/**
 * Checked online: the payload is the receipt this pod signed when it asked
 * the source (`checkFactOnline`).
 */
export const podCheck: ProofMethod = {
  method: "pod_check",
  version: 1,
  async verify({ payload }) {
    if (typeof payload !== "string" || payload.length > MAX_RECEIPT_CHARS) {
      return FAILURES.malformed;
    }
    try {
      const read = verifyOwnPodReceipt(payload);
      if (!read.ok) return FAILURES[read.reason];
      const { statementDigest, checkedAt } = read.claims;
      return { result: "valid", digest: statementDigest, checkedAt };
    } catch (err) {
      // This pod holds no usable key, or no address: it cannot judge.
      if (err instanceof PodIdentityError) return FAILURES.other_key;
      throw err;
    }
  },
};
