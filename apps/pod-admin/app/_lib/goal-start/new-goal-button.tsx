"use client";

/**
 * The Goals page's ONE filled button: opens the start sheet and, once the
 * goal is started, opens its page (inside the project it was filed in).
 */

import { Button } from "@heroui/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useT } from "../../../lib/i18n/locale-provider";
import { projectGoalHref } from "../lens/hrefs";
import { GOAL_START_CATALOGS } from "./copy";
import { GoalStartSheet } from "./goal-start-sheet";

export function NewGoalButton({ projectId }: { projectId: string }) {
  const t = useT(GOAL_START_CATALOGS);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button color="primary" onPress={() => setOpen(true)}>
        {t("start.open")}
      </Button>
      <GoalStartSheet
        projectId={projectId}
        open={open}
        onClose={() => setOpen(false)}
        onStarted={(goal) =>
          router.push(projectGoalHref(goal.projectId, goal.id))
        }
      />
    </>
  );
}
