/**
 * WHO WOULD LEARN OF IT. A record's "last interaction" is one stored value
 * that every reader of the record sees, so a private record or conversation
 * may date it only when nobody else reads the record.
 *
 * The test needs the read floors of `@synap/api`, which this package must not
 * import: the API registers it at load (`utils/interaction-audience.ts`), the
 * pattern of `registerObjectRoomFloor`. A process that registers nothing (a
 * script) treats every record as shared: a private source dates nothing there.
 */

/** A source that is not everyone's: a record in no space, or a conversation. */
export interface PrivateInteractionSource {
  kind: "record" | "channel";
  id: string;
  ownerUserId: string;
}

/**
 * `true` = a person other than the source's owner reads `targetId` and does not
 * read the source.
 */
type Provider = (
  targetId: string,
  source: PrivateInteractionSource
) => Promise<boolean>;

let provider: Provider | null = null;

export function registerInteractionAudienceProvider(fn: Provider | null): void {
  provider = fn;
}

export async function learnedByOthers(
  targetId: string,
  source: PrivateInteractionSource
): Promise<boolean> {
  return provider ? provider(targetId, source) : true;
}
