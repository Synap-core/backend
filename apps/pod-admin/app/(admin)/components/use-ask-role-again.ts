"use client";

/**
 * Next renders the console's layout once and keeps it between its pages, so a
 * role the pod did not answer in time would stay the smaller console until a
 * full reload. While the answer is missing the shell asks the server again,
 * once per wait of {@link ASK_AGAIN_AFTER_MS}, then stops. It only repeats the
 * question: what is shown is always the pod's answer.
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Together under the proxy's 30 s memory (`GATE_ANSWER_TTL_MS`), so a page the
 * role gates is refreshed from a remembered yes: a refresh the proxy answers
 * with its 503 page would replace the page the person is on.
 */
export const ASK_AGAIN_AFTER_MS = [2_000, 5_000, 10_000] as const;

export function useAskRoleAgain(unsettled: boolean): void {
  const router = useRouter();
  const asked = useRef(0);
  useEffect(() => {
    if (!unsettled) {
      asked.current = 0;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      const after = ASK_AGAIN_AFTER_MS[asked.current];
      if (after === undefined) return;
      timer = setTimeout(() => {
        asked.current += 1;
        router.refresh();
        wait();
      }, after);
    };
    wait();
    return () => clearTimeout(timer);
  }, [unsettled, router]);
}
