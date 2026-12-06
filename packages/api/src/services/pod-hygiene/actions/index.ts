/**
 * Cleanup pack v3 actions: the registry, plus every built-in handler. A
 * handler module registers itself at load (`registerCleanupAction`); import
 * it here so every process that files or applies a pack has it.
 */
export * from "./registry.js";
