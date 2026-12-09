/**
 * Who reads which personality (0471, design 880e6ec7): a pod-wide row is every
 * person's, a `person` row its owner's only. THE predicate: the access registry
 * rule on `personalities` and the chat-turn resolver
 * (`services/personalities/personalities.ts`) both read it.
 */
import { and, eq, or } from "@synap/database";
import { personalities } from "@synap/database/schema";
import type { SQL } from "drizzle-orm";

export function personalityVisibleWhere(userId: string): SQL {
  return or(
    eq(personalities.scope, "pod"),
    and(
      eq(personalities.scope, "person"),
      eq(personalities.ownerUserId, userId)
    )
  ) as SQL;
}
