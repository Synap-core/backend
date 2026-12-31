/**
 * @synap/search Package
 * Typesense search integration
 */

// Client
export {
  getTypesenseClient,
  getTypesenseAdminClient,
  testConnection,
} from "./client.js";

// Readiness: one derivation for /health, the resource alerts and the catch-up
export * from "./readiness.js";

// Collections
export * from "./collections/index.js";

// Indexers
export * from "./indexers/index.js";

// Services
export * from "./services/index.js";

// Types
export * from "./types/index.js";

// Utils
export * from "./utils/workspace-scope.js";
export * from "./utils/own-address.js";
