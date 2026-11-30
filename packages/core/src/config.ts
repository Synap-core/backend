/**
 * Centralized Configuration Management
 *
 * Provides type-safe, validated configuration from environment variables.
 * All packages should use this instead of directly accessing process.env.
 *
 * @example
 * ```typescript
 * import { config } from '@synap-core/core';
 *
 * const dbUrl = config.database.url;
 * const storageProvider = config.storage.provider;
 * ```
 */

import { z } from "zod";
import { createLogger } from "./logger.js";
import { controlPlaneBaseUrl } from "./control-plane-url.js";

const configLogger = createLogger({ module: "config" });

// ============================================================================
// CONFIGURATION SCHEMAS
// ============================================================================

const DatabaseConfigSchema = z.object({
  dialect: z.enum(["postgres"]).default("postgres"),
  url: z.string().min(1, {
    message: "DATABASE_URL is required (PostgreSQL connection string)",
  }),
});

const StorageConfigSchema = z.object({
  provider: z.enum(["r2", "minio", "local"]).default("minio"), // MinIO default; R2 auto-detect; "local" = embedded filesystem (LOCAL_MODE/embedded pod)
  // R2 config
  r2AccountId: z.string().optional(),
  r2AccessKeyId: z.string().optional(),
  r2SecretAccessKey: z.string().optional(),
  r2BucketName: z.string().default("synap-storage"),
  r2PublicUrl: z.string().optional(),
  // MinIO config
  minioEndpoint: z.string().default("http://localhost:9000"),
  // SECURITY: the well-known "minioadmin" default is dev-only. In production an
  // unset credential resolves to "" and is rejected at load time (see loadConfig)
  // when MinIO is the active provider — never a silent default admin credential.
  minioAccessKeyId: z
    .string()
    .default(process.env.NODE_ENV === "production" ? "" : "minioadmin"),
  minioSecretAccessKey: z
    .string()
    .default(process.env.NODE_ENV === "production" ? "" : "minioadmin"),
  minioBucketName: z.string().default("synap-storage"),
  minioPublicUrl: z.string().optional(),
});

/**
 * What the backend itself reads about AI: the embeddings it computes. Which
 * model answers a chat or runs an agent is the pod's choice
 * (`pod_settings.intelligenceDefaults`, the `ai_providers` table) and the
 * Intelligence Service's, never this process's env. The provider, streaming,
 * Anthropic and OpenAI model, token and temperature variables that used to
 * fill this object had no reader but a boot warning; they were removed
 * (wave W1 of the env-config plan, 29 Nov 2026).
 */
const AIConfigSchema = z.object({
  openai: z.object({
    /** Used by OpenAI embeddings (`@synap/ai-embeddings`). */
    apiKey: z.string().optional(),
  }),
  embeddings: z.object({
    provider: z.enum(["openai", "deterministic"]).default("deterministic"), // Default to deterministic (no API key needed)
    model: z.string().default("text-embedding-3-small"),
  }),
});

const AuthConfigSchema = z.object({
  // Ory Stack
  kratosPublicUrl: z.string().optional(),
  kratosAdminUrl: z.string().optional(),
  // OAuth Providers (optional)
  googleClientId: z.string().optional(),
  googleClientSecret: z.string().optional(),
  githubClientId: z.string().optional(),
  githubClientSecret: z.string().optional(),
});

const ServerConfigSchema = z.object({
  port: z.coerce.number().default(3000),
  nodeEnv: z.enum(["development", "production", "test"]).default("development"),
  corsOrigins: z.string().optional(),
  logLevel: z
    .enum(["trace", "debug", "info", "warn", "error", "fatal"])
    .default("info"),
  /**
   * @deprecated Optional legacy external-service URL. It never establishes
   * federation trust; that is exclusively the Pod-local trusted-issuer registry.
   * Kept only for operational integrations that have not yet been generalized.
   */
  controlPlaneUrl: z.string().url().optional(),
  /** Shared pod mode: multiple users share this pod (each gets one workspace). */
  sharedPodMode: z.coerce.boolean().default(false),
  /** Disable pgvector semantic search (use on shared pods where workspace isolation is impractical). */
  vectorSearchEnabled: z.coerce.boolean().default(true),
  /**
   * Local Mode: embedded single-user pod with no Kratos.
   * Requires LOCAL_AUTH_TOKEN to be set. Incompatible with KRATOS_PUBLIC_URL
   * (if both are set the process exits at startup with a loud error).
   */
  localMode: z.coerce.boolean().default(false),
  /**
   * The bearer token the Electron host generates and passes to the local pod.
   * Required when localMode=true; ignored otherwise.
   */
  localAuthToken: z.string().optional(),
});

const Mem0ConfigSchema = z.object({
  apiUrl: z.string().optional(),
  apiKey: z.string().optional(),
  dbPassword: z.string().optional(),
  logLevel: z.string().optional(),
});

const ConfigSchema = z.object({
  database: DatabaseConfigSchema,
  storage: StorageConfigSchema,
  ai: AIConfigSchema,
  auth: AuthConfigSchema,
  server: ServerConfigSchema,
  mem0: Mem0ConfigSchema,
});

export type Config = z.infer<typeof ConfigSchema>;
export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;
// StorageConfig with provider always set (after auto-detection)
export type StorageConfig = Omit<
  z.infer<typeof StorageConfigSchema>,
  "provider"
> & {
  provider: "r2" | "minio" | "local";
};
export type AIConfig = z.infer<typeof AIConfigSchema>;
export type AuthConfig = z.infer<typeof AuthConfigSchema>;
export type ServerConfig = z.infer<typeof ServerConfigSchema>;
export type Mem0Config = z.infer<typeof Mem0ConfigSchema>;

// ============================================================================
// CONFIGURATION LOADER
// ============================================================================

/**
 * Load and validate configuration from environment variables
 *
 * @returns Validated configuration object
 * @throws Error if required configuration is invalid
 */
function loadConfig(): Config {
  try {
    // Auto-detect storage provider if not explicitly set
    const explicitProvider = process.env.STORAGE_PROVIDER as
      "r2" | "minio" | "local" | undefined;
    const hasR2Credentials =
      process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY;

    // If provider not set, auto-detect: use R2 if credentials exist, otherwise MinIO.
    // "local" (embedded filesystem) is only ever selected explicitly via STORAGE_PROVIDER=local.
    const detectedProvider: "r2" | "minio" | "local" =
      explicitProvider || (hasR2Credentials ? "r2" : "minio");

    const rawConfig = {
      database: {
        dialect: "postgres" as const,
        url: process.env.DATABASE_URL,
      },
      storage: {
        provider: detectedProvider,
        r2AccountId: process.env.R2_ACCOUNT_ID,
        r2AccessKeyId: process.env.R2_ACCESS_KEY_ID,
        r2SecretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
        r2BucketName: process.env.R2_BUCKET_NAME,
        r2PublicUrl: process.env.R2_PUBLIC_URL,
        minioEndpoint: process.env.MINIO_ENDPOINT,
        // Support both naming conventions (MINIO_ACCESS_KEY_ID for consistency, MINIO_ACCESS_KEY for docker-compose)
        minioAccessKeyId:
          process.env.MINIO_ACCESS_KEY_ID || process.env.MINIO_ACCESS_KEY,
        minioSecretAccessKey:
          process.env.MINIO_SECRET_ACCESS_KEY || process.env.MINIO_SECRET_KEY,
        minioBucketName:
          process.env.MINIO_BUCKET_NAME || process.env.MINIO_BUCKET,
        minioPublicUrl: process.env.MINIO_PUBLIC_URL,
      },
      ai: {
        openai: {
          apiKey: process.env.OPENAI_API_KEY,
        },
        embeddings: {
          // Auto-detect: use deterministic if no OpenAI key or provider, otherwise default to openai
          provider:
            process.env.EMBEDDING_PROVIDER ||
            (process.env.OPENAI_API_KEY ? "openai" : "deterministic"),
          model:
            process.env.EMBEDDING_MODEL ?? process.env.OPENAI_EMBEDDING_MODEL,
        },
      },
      auth: {
        // Ory Stack
        kratosPublicUrl: process.env.KRATOS_PUBLIC_URL,
        kratosAdminUrl: process.env.KRATOS_ADMIN_URL,
        // OAuth Providers
        googleClientId: process.env.GOOGLE_CLIENT_ID,
        googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
        githubClientId: process.env.GITHUB_CLIENT_ID,
        githubClientSecret: process.env.GITHUB_CLIENT_SECRET,
      },
      server: {
        port: process.env.PORT,
        nodeEnv: process.env.NODE_ENV,
        corsOrigins: process.env.CORS_ORIGINS,
        logLevel: process.env.LOG_LEVEL,
        controlPlaneUrl: controlPlaneBaseUrl() ?? undefined,
        sharedPodMode: process.env.SHARED_POD_MODE,
        vectorSearchEnabled: process.env.VECTOR_SEARCH_ENABLED,
        localMode: process.env.LOCAL_MODE,
        localAuthToken: process.env.LOCAL_AUTH_TOKEN || undefined,
      },
      mem0: {
        apiUrl: process.env.MEM0_API_URL,
        apiKey: process.env.MEM0_API_KEY,
        dbPassword: process.env.MEM0_DB_PASSWORD,
        logLevel: process.env.MEM0_LOG_LEVEL,
      },
    };

    const parsedConfig = ConfigSchema.parse(rawConfig);

    // Override provider with auto-detected value if not explicitly set
    // This ensures we use MinIO by default if R2 credentials are missing
    const config: Config = {
      ...parsedConfig,
      storage: {
        ...parsedConfig.storage,
        provider: explicitProvider || detectedProvider, // Use explicit or auto-detected
      },
    };

    // SECURITY: production MinIO must never fall back to an empty/default
    // credential. Dev keeps the "minioadmin" convenience default (set above).
    if (
      config.server.nodeEnv === "production" &&
      config.storage.provider === "minio" &&
      (!config.storage.minioAccessKeyId || !config.storage.minioSecretAccessKey)
    ) {
      throw new Error(
        "Production MinIO storage requires MINIO_ACCESS_KEY_ID and MINIO_SECRET_ACCESS_KEY (refusing to use a default credential)"
      );
    }

    // Log configuration status (without secrets)
    configLogger.info(
      {
        database: { connected: !!config.database.url },
        storage: {
          provider: config.storage.provider,
          autoDetected: !explicitProvider,
        },
        server: { port: config.server.port, env: config.server.nodeEnv },
      },
      "Configuration loaded"
    );

    return config;
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issues = error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      }));
      configLogger.error({ issues }, "Configuration validation failed");
      throw new Error(
        `Invalid configuration: ${issues.map((i) => `${i.path}: ${i.message}`).join(", ")}`
      );
    }
    throw error;
  }
}

/**
 * Global configuration instance
 *
 * Loaded once at module initialization.
 * All packages should import this instead of accessing process.env directly.
 *
 * @example
 * ```typescript
 * import { config } from '@synap-core/core';
 *
 * const dbUrl = config.database.url;
 * const storageProvider = config.storage.provider;
 * ```
 */
export const config = loadConfig();

// Make config available globally for lazy access (avoids circular dependencies)
if (typeof globalThis !== "undefined") {
  (globalThis as any).__synap_core_module = { config };
}

/**
 * Validate required configuration for specific features
 *
 * @param feature - Feature name (e.g., 'r2', 'ory', 'ai', 'postgres')
 * @throws Error if required configuration is missing
 *
 * @example
 * ```typescript
 * validateConfig('r2');
 * // Throws if R2 credentials are missing
 * ```
 */
export function validateConfig(
  feature: "r2" | "ory" | "ai" | "postgres" | "mem0" | "intelligenceHub"
): void {
  switch (feature) {
    case "r2":
      if (
        !config.storage.r2AccountId ||
        !config.storage.r2AccessKeyId ||
        !config.storage.r2SecretAccessKey
      ) {
        throw new Error(
          "R2 storage requires R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY environment variables"
        );
      }
      break;

    case "ory":
      // LOCAL_MODE bypasses all Ory requirements — the embedded pod uses
      // fixed-identity auth (LOCAL_AUTH_TOKEN) instead of Kratos.
      if (config.server.localMode) {
        break;
      }
      if (!config.auth.kratosPublicUrl) {
        throw new Error(
          "Ory Stack requires the KRATOS_PUBLIC_URL environment variable"
        );
      }
      break;

    case "ai": {
      const { openai, embeddings } = config.ai;

      if (embeddings.provider === "openai" && !openai.apiKey) {
        configLogger.warn(
          "OPENAI_API_KEY is missing. OpenAI embeddings will not work. Falling back to deterministic embeddings."
        );
      }

      break;
    }

    case "postgres":
      if (!config.database.url) {
        throw new Error(
          "PostgreSQL requires DATABASE_URL environment variable"
        );
      }
      break;

    case "mem0":
      if (!config.mem0.apiKey) {
        throw new Error("Mem0 requires MEM0_API_KEY environment variable");
      }
      if (!config.mem0.apiUrl) {
        throw new Error("Mem0 requires MEM0_API_URL environment variable");
      }
      break;

    case "intelligenceHub": {
      const hubUrl = process.env.INTELLIGENCE_HUB_URL;
      const hubApiKey = process.env.INTELLIGENCE_HUB_API_KEY;

      if (!hubUrl) {
        configLogger.warn(
          "INTELLIGENCE_HUB_URL is not set — AI routing will fall back to http://localhost:3002. " +
            "Set this in production to route agent requests to the correct intelligence service."
        );
      }

      if (!hubApiKey) {
        configLogger.warn(
          "INTELLIGENCE_HUB_API_KEY is not set — embedding workers and default intelligence routing " +
            "will send unauthenticated requests to the hub. Set this in production."
        );
      }

      if (config.server.nodeEnv === "production" && (!hubUrl || !hubApiKey)) {
        configLogger.warn(
          "INTELLIGENCE_HUB_URL or INTELLIGENCE_HUB_API_KEY is not set in production. " +
            "AI features (chat, search, analysis) will be disabled until an Intelligence Service is configured."
        );
      }
      break;
    }
  }
}
