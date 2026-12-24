export interface SyncConnectorRecord {
  externalId: string;
  model: string;
  data: Record<string, unknown>;
  lastModified?: Date;
}

export interface SyncConnectorSession {
  sessionToken: string;
  redirectUrl: string;
}

export interface SyncConnectorConnection {
  connectionId: string;
  provider: string;
  userId: string;
  /** Null when the broker did not report it — unknown, never "now". */
  createdAt: Date | null;
  lastSyncAt?: Date;
  /**
   * The broker reports this connection as errored (e.g. its refresh token died,
   * "refresh limit reached"). LIVE-VERIFIED: self-hosted Nango's `GET /connection`
   * returns a per-connection `errors[]` array. This is the PROACTIVE health
   * signal — without it a dead connection only reveals itself when a dispatch
   * happens to pick it, so the registry keeps reporting it "healthy".
   */
  hasError?: boolean;
  /**
   * Bound to a pod object (an entity or project): a deliberate second account
   * of the same provider, never superseded by a reconnect (stale-connections).
   */
  objectScoped?: boolean;
  /**
   * The OAuth scopes the provider granted (`granted-scopes.ts`). Only the
   * by-id read (`getConnectionResult`) carries it; a list never does.
   * `undefined` = the broker did not say (keep what is stored); `null` = read,
   * and the provider reported none.
   */
  grantedScopes?: string[] | null;
}

export interface SyncConnector {
  readonly name: string;
  isConfigured(): boolean;
  createSession(
    userId: string,
    provider: string,
    workspaceId: string
  ): Promise<SyncConnectorSession>;
  listConnections(userId: string): Promise<SyncConnectorConnection[]>;
  revokeConnection(
    connectionId: string,
    providerConfigKey?: string
  ): Promise<void>;
  fetchRecords(
    connectionId: string,
    model: string,
    since?: Date
  ): Promise<SyncConnectorRecord[]>;
}

/**
 * Registry of sync connectors, keyed by `name`, exposing the public shape
 * (`register`/`get`/`list`) every existing sync caller imports.
 */
export class SyncConnectorRegistry {
  private connectors = new Map<string, SyncConnector>();

  register(c: SyncConnector): void {
    this.connectors.set(c.name, c);
  }

  get(name: string): SyncConnector | undefined {
    return this.connectors.get(name);
  }

  list(): SyncConnector[] {
    return [...this.connectors.values()].filter((c) => c.isConfigured());
  }
}

export const syncConnectorRegistry = new SyncConnectorRegistry();
