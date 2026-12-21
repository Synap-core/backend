"use client";

/**
 * `/sources/add`: "Add a source", the step flow (Island): one question per
 * step. The flow is `_lib/add-source.tsx`; this route only mounts it.
 */

import { AddSource } from "./_lib/add-source";

export default function AddSourceRoute() {
  return <AddSource />;
}
