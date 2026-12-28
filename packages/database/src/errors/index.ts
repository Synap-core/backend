/**
 * Custom Error Classes for Dynamic Schema System
 */

export class ProfileNotFoundError extends Error {
  constructor(
    public readonly identifier: string,
    public readonly userId: string,
    public readonly workspaceId: string
  ) {
    super(
      `Profile not found or not accessible: ${identifier} (user: ${userId}, workspace: ${workspaceId})`
    );
    this.name = "ProfileNotFoundError";
  }
}

/** A field's value the write carried that is not one of its options. */
export interface RefusedOption {
  /** The property's key. */
  field: string;
  /** The values the field does not offer (one, or each unknown pick of a multi-select). */
  rejected: string[];
}

export class PropertyValidationError extends Error {
  constructor(
    public readonly errors: Array<{ field: string; message: string }>,
    public readonly profileId: string,
    /**
     * The values refused because they are not an option of their field, typed
     * (the message says the same in words): what lets a door tell a person that
     * a waiting template update adds the state. Empty for any other refusal.
     */
    public readonly refusedOptions: RefusedOption[] = [],
    /** The space whose lens the write was checked through; null = pod-wide. */
    public readonly workspaceId: string | null = null,
    /**
     * The same refusals by the property's KEY (`errors[].field` is only a
     * position): what lets a door write the rest without the refused value.
     * Empty when the caller of this constructor knows no keys.
     */
    public readonly issues: ReadonlyArray<{
      key: string;
      message: string;
    }> = []
  ) {
    const errorMessages = errors
      .map((e) => `${e.field}: ${e.message}`)
      .join(", ");
    super(
      `Property validation failed for profile ${profileId}: ${errorMessages}`
    );
    this.name = "PropertyValidationError";
    this.errors = errors;
  }
}

export class PropertyDefinitionNotFoundError extends Error {
  constructor(public readonly slug: string) {
    super(`Property definition not found: ${slug}`);
    this.name = "PropertyDefinitionNotFoundError";
  }
}

export class InheritanceCycleError extends Error {
  constructor(
    public readonly profileId: string,
    public readonly parentProfileId: string,
    public readonly cycle: string[]
  ) {
    super(
      `Inheritance cycle detected: ${cycle.join(" → ")} → ${profileId} (attempting to set parent: ${parentProfileId})`
    );
    this.name = "InheritanceCycleError";
  }
}

export class IndexingError extends Error {
  constructor(
    public readonly entityId: string,
    public readonly propertySlug: string,
    public readonly originalError: Error
  ) {
    super(
      `Failed to index property ${propertySlug} for entity ${entityId}: ${originalError.message}`
    );
    this.name = "IndexingError";
    this.cause = originalError;
  }
}

export class ProfileSlugConflictError extends Error {
  constructor(
    public readonly slug: string,
    public readonly scope: string
  ) {
    super(`Profile slug already exists: ${slug} (scope: ${scope})`);
    this.name = "ProfileSlugConflictError";
  }
}

export class PropertySlugConflictError extends Error {
  constructor(public readonly slug: string) {
    super(`Property definition slug already exists: ${slug}`);
    this.name = "PropertySlugConflictError";
  }
}

export class FacetProfileKindError extends Error {
  constructor(
    public readonly profileId: string,
    public readonly profileSlug: string
  ) {
    super(
      `Profile '${profileSlug}' (${profileId}) is not a role profile — only profiles with profileKind = 'role' can be attached as facets`
    );
    this.name = "FacetProfileKindError";
  }
}

export class FacetKindMismatchError extends Error {
  constructor(
    public readonly profileSlug: string,
    public readonly entityKindSlug: string,
    public readonly applicableKinds: string[]
  ) {
    super(
      `Facet profile '${profileSlug}' is not applicable to entity kind '${entityKindSlug}' (applicable kinds: ${applicableKinds.join(", ")})`
    );
    this.name = "FacetKindMismatchError";
  }
}
