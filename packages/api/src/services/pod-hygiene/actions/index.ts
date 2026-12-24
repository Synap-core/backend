/**
 * Cleanup pack v3 actions: the registry, plus every built-in handler. A
 * handler module registers itself at load (`registerCleanupAction`); import
 * it here so every process that files or applies a pack has it.
 */
export * from "./registry.js";

// Pod health W2 lane B: the graph items.
import "./merge-entities.js";
import "./merge-playbooks.js";
import "./add-link.js";

// Pod health W2 lane C: the config items.
import "./retire-agent.js";
import "./widen-auto-approve.js";
import "./propose-reaction.js";

// Roster cleanup: a computer-less twin moves onto the computer its keys name.
import "./move-agent.js";
