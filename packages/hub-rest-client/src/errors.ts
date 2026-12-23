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

  /**
   * The pod's machine `code` when its body carries one (`IN_PROGRESS`,
   * `IDEMPOTENCY_KEY_REUSED`, `WRITE_LOOKUP_FAILED`...), else undefined.
   */
  get code(): string | undefined {
    const b = this.body;
    return b &&
      typeof b === "object" &&
      typeof (b as { code?: unknown }).code === "string"
      ? (b as { code: string }).code
      : undefined;
  }

  /** 422 `IDEMPOTENCY_KEY_REUSED`: that key already ran another request; nothing changed. Use a new key. */
  get isIdempotencyKeyReused(): boolean {
    return this.statusCode === 422 && this.code === "IDEMPOTENCY_KEY_REUSED";
  }

  /** 409 `IN_PROGRESS` with no operation to follow: the same request still runs; ask again later. */
  get isInProgress(): boolean {
    return this.statusCode === 409 && this.code === "IN_PROGRESS";
  }

  /** 503 `WRITE_LOOKUP_FAILED`: the pod could not check for a prior write and sent nothing; safe to retry. */
  get isWriteLookupFailed(): boolean {
    return this.statusCode === 503 && this.code === "WRITE_LOOKUP_FAILED";
  }
}

/**
 * A guarded write the pod accepted (202 `outcome: "pending"`) that was still
 * running when this client stopped waiting for it (`pendingWaitMs`). It is NOT
 * an unknown outcome: the pod keeps running it, never runs it twice, and keeps
 * its answer. Read it with `client.getOperation(operationId)`, or send the same
 * request again to get its answer.
 */
export class HubWritePendingError extends Error {
  readonly outcome = "pending" as const;
  readonly method: string;
  readonly path: string;
  readonly operationId: string;

  constructor(opts: { method: string; path: string; operationId: string }) {
    super(
      `Hub ${opts.method} ${opts.path}: still running on the pod (operation ${opts.operationId}). It will not run twice: read it with getOperation(), or send the same request again.`
    );
    this.name = "HubWritePendingError";
    this.method = opts.method;
    this.path = opts.path;
    this.operationId = opts.operationId;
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
