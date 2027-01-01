"use client";

/**
 * The onboarding step this person still has due, or null. The top bar's mark
 * leads to it from any page but Home, whose setup card says it; the security
 * line waits on it (`nudgeMarks`): one nudge at a time, the journey first.
 *
 * The rule is the model's (`dueSetupStep`, `start/_lib/start-model.ts`)
 * over the ONE read the root gate makes (`onboarding.startState`). This file
 * only reads it:
 *  - asked again each time the shell mounts (`refetchOnMount: "always"`) and
 *    taken only from an answer the pod gave in THIS mount: the query cache is
 *    kept on disk (`lib/query-persist.ts`), and a copy from before the person
 *    finished setup must not point at a step already done;
 *  - a failed read is no step: the ways-in mark speaks for itself;
 *  - only a pod admin is asked: a member is never onboarded (v1).
 */

import { usePathname } from "next/navigation";
import { trpc } from "../../../lib/trpc";
import { dueSetupStep, type DueSetupStep } from "../../start/_lib/start-model";
import { useConsoleRole } from "./side-nav-role";

export function useDueSetupStep(): DueSetupStep | null {
  const role = useConsoleRole();
  const pathname = usePathname() ?? "";
  const read = trpc.onboarding.startState.useQuery(undefined, {
    enabled: role === "admin",
    retry: false,
    refetchOnMount: "always",
  });
  const answered =
    read.isFetchedAfterMount && !read.isError && read.data ? read.data : null;
  return dueSetupStep({ role, pathname, read: answered });
}
