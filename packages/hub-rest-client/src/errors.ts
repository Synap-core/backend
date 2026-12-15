/**
 * Hub Protocol REST API error class.
 * Thrown when the server returns a non-2xx response.
 */
export class HubApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly body?: unknown
  ) {
    super(message);
    this.name = "HubApiError";
  }

  get isUnauthorized(): boolean {
    return this.statusCode === 401;
  }

  get isForbidden(): boolean {
    return this.statusCode === 403;
  }

  get isNotFound(): boolean {
    return this.statusCode === 404;
  }

  get isServerError(): boolean {
    return this.statusCode >= 500;
  }
}

/**
 * A write whose outcome is UNKNOWN: it was (or may have been) sent, and no
 * answer came back that says whether it landed — a timeout, a reset after the
 * request left, or a 408/502/503/504 from the pod or its edge (the pod's own
 * request timeout answers 503 AFTER the handler has written).
 *
 * The client never re-sends such a write by itself: a re-send duplicated
 * captures, capability runs and session writes (findings 3cbfd0fa, 26aa479c,
 * 71358e8e). The caller decides: read the target back, or re-send with the
 * same `idempotencyKey` once the pod keeps durable write receipts.
 */
export class HubOutcomeUnknownError extends Error {
  readonly outcome = "unknown" as const;
  readonly method: string;
  readonly path: string;
  /** The `Idempotency-Key` the write was sent with. */
  readonly idempotencyKey: string | undefined;
  /** The HTTP status when one came back (408/502/503/504); absent on a timeout or reset. */
  readonly statusCode: number | undefined;

  constructor(opts: {
    method: string;
    path: string;
    idempotencyKey?: string;
    statusCode?: number;
    cause?: unknown;
  }) {
    const why =
      opts.statusCode !== undefined
        ? `HTTP ${opts.statusCode}`
        : opts.cause instanceof Error
          ? `${opts.cause.name}: ${opts.cause.message}`
          : "no response";
    super(
      `Hub ${opts.method} ${opts.path}: outcome unknown (${why}). The write may have landed: read it back before sending it again.`,
      { cause: opts.cause }
    );
    this.name = "HubOutcomeUnknownError";
    this.method = opts.method;
    this.path = opts.path;
    this.idempotencyKey = opts.idempotencyKey;
    this.statusCode = opts.statusCode;
  }
}
