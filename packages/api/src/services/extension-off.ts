/**
 * An extension (a template composed onto a space, recorded in the space's
 * `settings.template.packs`) can be switched OFF there. Applying it again
 * would bring its views and processes back, so the ONE compose door refuses
 * with this error, as the `cause` of its `ComposeOverlayError`.
 */
export class ExtensionOffError extends Error {
  /** A refusal the caller can act on (`refusalCodeInCause`): 412, never 500. */
  readonly code = "PRECONDITION_FAILED" as const;

  constructor(
    readonly slug: string,
    readonly workspaceId: string
  ) {
    super(
      `"${slug}" is switched off on this space, so it was not applied. Switch it on first.`
    );
    this.name = "ExtensionOffError";
  }
}

/** The `ExtensionOffError` in an error's cause chain, or null. */
export function extensionOffInCause(err: unknown): ExtensionOffError | null {
  let cursor: unknown = err;
  for (let depth = 0; cursor instanceof Error && depth < 6; depth++) {
    if (cursor instanceof ExtensionOffError) return cursor;
    cursor = cursor.cause;
  }
  return null;
}
