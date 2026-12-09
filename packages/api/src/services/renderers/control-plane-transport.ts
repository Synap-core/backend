/**
 * How the pod may reach its control plane for the official renderers: a
 * pod-signed token never travels over plain http.
 */

/** The only hosts a control plane may be reached at over plain http (development). */
const PLAIN_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** https, or http on localhost / 127.0.0.1 only. */
export function isSecureControlPlane(base: string): boolean {
  try {
    const url = new URL(base);
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" && PLAIN_HTTP_HOSTS.has(url.hostname))
    );
  } catch {
    return false;
  }
}
