/**
 * A JS `Date` bound inside a raw `sql` template, sent as ISO text.
 *
 * drizzle-orm's postgres-js driver (0.45, `postgres-js/driver.js`) makes the
 * serializer of every timestamp type the identity: its query builders send
 * ISO strings already (`PgTimestamp.mapToDriverValue`). A value interpolated
 * into a raw `sql` template skips that mapping, so a `Date` compared with a
 * timestamp column reaches postgres.js's string writer and throws
 * `ERR_INVALID_ARG_TYPE` ("Received an instance of Date"). In production
 * only: PGlite serializes a Date itself, so no test saw it. On the founder's
 * pod (20 Dec 2026) `claimWait` failed this way on every hold resume (23
 * times in 30 min), and about 28 raw-template sites interpolate date-named
 * values.
 *
 * Installed AFTER drizzle's: a Date becomes its ISO text, anything else
 * passes exactly as drizzle sends it. Scalar types only (timestamptz,
 * timestamp, date): an ISO instant is no `time`, and arrays keep drizzle's.
 * A Date the server types as text (`${d}::text`) is not covered: cast it as
 * `${d.toISOString()}`.
 */

/** timestamptz, timestamp, date. */
export const DATE_PARAM_TYPE_OIDS = ["1184", "1114", "1082"] as const;

type SerializingClient = {
  options: { serializers: Record<string, (value: unknown) => unknown> };
};

export function serializeDateParam(value: unknown): unknown {
  return value instanceof Date ? value.toISOString() : value;
}

/** Make the client send a Date param as ISO text (call after `drizzle(client)`). */
export function installDateSerializers(client: SerializingClient): void {
  for (const oid of DATE_PARAM_TYPE_OIDS) {
    client.options.serializers[oid] = serializeDateParam;
  }
}
