/**
 * What the pod's software ships now for one of Synap's own skills: the
 * "catalog" of a skill a person edited (`ensure-system-skills.ts`).
 *
 * The files are read there, and it hands its reader in when it loads (the
 * package's entry always loads it). The update code asks here, so it does not
 * import the reader of `skills/`: nearly every module reaches the update code,
 * and an edited skill file would select nearly every test
 * (`scripts/ci-changes.tripwire.test.ts`).
 */
export interface ShippedSystemSkill {
  version: string;
  name: string;
  words: Record<string, unknown>;
}

type Reader = (slug: string) => ShippedSystemSkill | null;
let reader: Reader | null = null;

export function provideShippedSystemSkills(read: Reader): void {
  reader = read;
}

/** Null: Synap no longer ships it. Not loaded is a failure, never that. */
export function shippedSystemSkill(slug: string): ShippedSystemSkill | null {
  if (!reader) throw new Error("Synap's own skills could not be read.");
  return reader(slug);
}
