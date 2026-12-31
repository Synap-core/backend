/** Every proof method this pod knows. To add one: its file, and one line. */
import { declared } from "./declared.js";
import { podCheck } from "./pod-check.js";
import type { ProofMethod } from "./types.js";

export const methodKey = (m: Pick<ProofMethod, "method" | "version">) =>
  `${m.method}@${m.version}`;

export const proofMethods = new Map<string, ProofMethod>([
  [methodKey(declared), declared],
  [methodKey(podCheck), podCheck],
]);
