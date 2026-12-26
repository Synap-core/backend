/**
 * What an act rule that hears every fact at any depth declares: it hears a
 * move another rule made (`hearsUnchained`) and is not under the chain-depth
 * cap (`underChainGuard`).
 *
 * An act that moves no status, so it cannot extend a chain.
 */
export const HEARS_EVERY_FACT = {
  hearsUnchained: true,
  underChainGuard: false,
} as const;
