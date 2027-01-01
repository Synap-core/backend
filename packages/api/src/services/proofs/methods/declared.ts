import type { ProofMethod } from "./types.js";

/** Someone said so. Never more than "unknown", whatever the payload holds. */
export const declared: ProofMethod = {
  method: "declared",
  version: 1,
  verify: async () => ({ result: "unknown", reason: "declared" }),
};
