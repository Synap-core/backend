"use client";

/**
 * An agent's ask about a PERSONALITY, on the review card. Create and edit are
 * drawn as the object with its words (`ProposedObject`, the parts a rule or a
 * skill is read with); an archive is one line. "Never changes access" is said
 * once, under either.
 */

import { Archive, Lock } from "lucide-react";
import type { PersonalityRequestView } from "@synap-core/types/proposals/readings";
import { useAllSkills } from "../../(admin)/tools/_lib/use-all-skills";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { knowhowT } from "../../_lib/knowhow/copy";
import type { KnowhowSkillSource } from "../../_lib/knowhow/knowhow-model";
import { personalityRequestRecord } from "./personality-request-model";
import { objectLayerOf } from "./proposed-object-model";
import { ProposedObject } from "./ProposedObject";

/** The create / edit body: mounted only for it, so only it reads the skills. */
function PersonalityObject({
  request,
  framed,
}: {
  request: PersonalityRequestView;
  framed: boolean;
}) {
  const t = knowhowT();
  const skills = useAllSkills({ includeExpired: true });
  const view = objectLayerOf({
    record: personalityRequestRecord(
      request,
      skills.skills as readonly KnowhowSkillSource[] | null
    ),
    entity: false,
  });
  return (
    <>
      <ProposedObject view={view} inline framed={framed} />
      {skills.isError && (
        <ResourceRowError
          compact
          message={t("skills.failed")}
          onRetry={skills.refetch}
        />
      )}
    </>
  );
}

export function PersonalityRequest({
  request,
  framed,
}: {
  request: PersonalityRequestView;
  framed: boolean;
}) {
  const t = knowhowT();
  return (
    <div data-personality-request={request.act} className="flex flex-col gap-3">
      {request.act === "archive" ? (
        <p className="flex min-w-0 items-center gap-2 text-[14px] font-medium text-foreground">
          <Archive
            aria-hidden
            className="h-4 w-4 shrink-0 text-foreground/70"
          />
          {t("personality.archiveAsk", { name: request.fields.name })}
        </p>
      ) : (
        <PersonalityObject request={request} framed={framed} />
      )}
      <p className="flex items-center gap-2 text-[12.5px] text-foreground/80">
        <Lock aria-hidden className="h-3.5 w-3.5 shrink-0 text-foreground/55" />
        {t("personality.lock")}
      </p>
    </div>
  );
}
