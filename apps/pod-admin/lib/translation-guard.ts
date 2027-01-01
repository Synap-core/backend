/**
 * A machine-translated page must never crash React.
 *
 * Chrome's Translate (and Safari's) replaces a text node with a <font>
 * element, so a node React still holds is no longer a child of the parent
 * React thinks it is. React's next `removeChild(child)` or
 * `insertBefore(node, ref)` then throws NotFoundError and the whole tree
 * unmounts (facebook/react#11538). The long-standing workaround, used here:
 * a child that is no longer inside `this` is already gone, so nothing is
 * removed; a node to insert before a moved one is still inserted, before the
 * element that now holds the moved node, else at the end. Never dropped: a
 * dropped insert would leave the next step blank.
 *
 * Pure builders so they can be tested without a DOM.
 */

type NodeLike = { parentNode: unknown };

export function tolerantRemoveChild<T extends NodeLike>(
  original: (this: unknown, child: T) => T
): (this: unknown, child: T) => T {
  return function (this: unknown, child: T): T {
    if (child && child.parentNode !== this) return child;
    return original.call(this, child);
  };
}

export function tolerantInsertBefore<T extends NodeLike>(
  original: (this: unknown, node: T, ref: T | null) => T
): (this: unknown, node: T, ref: T | null) => T {
  return function (this: unknown, node: T, ref: T | null): T {
    let at: T | null = ref;
    while (at && at.parentNode !== this) at = at.parentNode as T | null;
    return original.call(this, node, at ?? null);
  };
}

let installed = false;

/** Patches `Node.prototype` once per page load. Browser only. */
export function installTranslationGuard(): void {
  if (installed || typeof Node === "undefined") return;
  installed = true;
  const proto = Node.prototype;
  proto.removeChild = tolerantRemoveChild(
    proto.removeChild
  ) as typeof proto.removeChild;
  proto.insertBefore = tolerantInsertBefore(
    proto.insertBefore as never
  ) as typeof proto.insertBefore;
}
