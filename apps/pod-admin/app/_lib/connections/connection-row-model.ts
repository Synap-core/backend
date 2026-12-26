/**
 * What the shared connection row decides, with no screen in it: which of its
 * four states a read is in, and where "Add another" goes. The words are the
 * row's catalog; the connections are the server's (`connectors.connectionsFor`).
 */

import type { ConnectionCardInput } from "./connection-card";

export type ConnectionsRead =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "ok";
      connections: readonly ConnectionCardInput[];
      /** True when a store could not be read: the list may be missing some. */
      partial: boolean;
    };

export type ConnectionRowView =
  | { view: "loading" }
  | { view: "failed" }
  | { view: "empty" }
  | {
      view: "cards";
      connections: readonly ConnectionCardInput[];
      partial: boolean;
    };

/** A failed read is its own answer; an empty one says nothing is connected. */
export function rowViewOf(read: ConnectionsRead): ConnectionRowView {
  if (read.state === "loading") return { view: "loading" };
  if (read.state === "failed") return { view: "failed" };
  return read.connections.length === 0
    ? { view: "empty" }
    : { view: "cards", connections: read.connections, partial: read.partial };
}

/**
 * Add a source, on this service, coming back to this page. `return` is a path
 * this console serves; anything else is dropped. A service the marks do not
 * know opens the plain list of tools. `add` (default) asks for ANOTHER account;
 * `replaces` is a reconnect of that one broker connection instead.
 */
export function addAnotherHref(input: {
  service: string | null;
  returnTo: string | null;
  add?: boolean;
  replaces?: string | null;
}): string {
  const q = new URLSearchParams();
  if (input.service) {
    q.set("step", "service");
    q.set("service", input.service);
    if (input.replaces) q.set("replaces", input.replaces);
    else if (input.add !== false) q.set("add", "1");
  }
  if (input.returnTo && /^\/(?!\/)/.test(input.returnTo)) {
    q.set("return", input.returnTo);
  }
  const s = q.toString();
  return s ? `/sources/add?${s}` : "/sources/add";
}
