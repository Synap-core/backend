/**
 * The name a broker connection mirrored into the registry carries:
 * `<provider config key> · <last 6 of the broker connection id>`. The sync
 * writes no provider_integration_id on such a pointer row, so this name is
 * the only place the row keeps which broker integration it came from. ONE
 * home for the shape: the sync writes it with `mirroredConnectionName`, and
 * Sources reads the key back with `providerKeyOfMirroredName` when the row's
 * capability no longer names a service (a leftover connection), so the row
 * joins that service instead of standing alone under a broker id.
 */

const SEPARATOR = " · ";
const ID_TAIL = 6;

export function mirroredConnectionName(
  providerConfigKey: string,
  connectionId: string
): string {
  return `${providerConfigKey}${SEPARATOR}${connectionId.slice(-ID_TAIL)}`;
}

/**
 * The provider config key of a name `mirroredConnectionName` wrote, or null
 * for any other name (a renamed row, a key, a hook).
 */
export function providerKeyOfMirroredName(
  name: string | null | undefined
): string | null {
  if (!name) return null;
  const at = name.lastIndexOf(SEPARATOR);
  if (at <= 0) return null;
  const tail = name.slice(at + SEPARATOR.length);
  if (tail.length === 0 || tail.length > ID_TAIL) return null;
  return name.slice(0, at);
}
