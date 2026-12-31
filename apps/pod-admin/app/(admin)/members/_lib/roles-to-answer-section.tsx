"use client";

/**
 * The people who joined before roles existed, for their OWNER to answer: take
 * part, or only read. One person at a time, or everybody at once; both answers
 * weigh the same, neither is recommended. Drawn only while somebody waits, and
 * only for whoever answers (`grantRoles.toAnswer` is empty for anybody else).
 */
import { useState } from "react";
import { addToast, Button } from "@heroui/react";
import { UserRound } from "lucide-react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { personError } from "../../../_lib/person-error";
import { ResourceRow, ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };
const ANSWERS = ["member", "viewer"] as const;
/** How many are listed at rest; "Show all" opens the rest. */
const SHOWN = 5;

export function RolesToAnswerSection() {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const [all, setAll] = useState(false);
  const waiting = trpc.grantRoles.toAnswer.useQuery(undefined, {
    staleTime: 30_000,
  });
  const answer = trpc.grantRoles.answer.useMutation({
    onSuccess: () => {
      addToast({ title: t("answer.done"), color: "default" });
      void utils.grantRoles.invalidate();
      void utils.workspaces.listPodMembers.invalidate();
      void utils.workspaces.listInvites.invalidate();
      void utils.signals.invalidate();
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: t("answer.failed"),
        description: personError(e),
        color: "danger",
      });
    },
  });

  if (waiting.isError)
    return (
      <ResourceRowError
        message={t("answer.loadFailed")}
        onRetry={() => void waiting.refetch()}
      />
    );
  const people = waiting.data ?? [];
  if (people.length === 0) return null;

  /** The two answers, for one person or for everybody (`key` undefined). */
  const buttons = (key?: string, name?: string) => (
    <div className="flex flex-wrap items-center gap-2">
      {ANSWERS.map((role) => {
        const words = t(key ? `answer.${role}` : `answer.${role}.all`);
        return (
          <Button
            key={role}
            size="sm"
            variant="flat"
            radius="md"
            isDisabled={answer.isPending}
            isLoading={
              answer.isPending &&
              answer.variables?.role === role &&
              answer.variables?.keys?.[0] === key
            }
            aria-label={
              name ? t("answer.for", { answer: words, name }) : undefined
            }
            onPress={() =>
              answer.mutate({ role, ...(key ? { keys: [key] } : {}) })
            }
          >
            {words}
          </Button>
        );
      })}
    </div>
  );

  const shown = all ? people : people.slice(0, SHOWN);
  return (
    <SectionCard
      title={t("answer.title", { n: people.length })}
      hint={t("answer.hint")}
      actions={people.length > 1 ? buttons() : undefined}
    >
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {shown.map((p) => {
          const name = p.name ?? p.email ?? p.key;
          return (
            <ResourceRow
              key={p.key}
              Icon={UserRound}
              wrap
              primary={name}
              secondary={[
                ...(p.places.length > 0
                  ? p.places.map(
                      (at) => at.name ?? t(`answer.other.${at.kind}`)
                    )
                  : [t("answer.pod")]),
                ...(p.invited ? [t("answer.invited")] : []),
              ].join(" · ")}
              actions={buttons(p.key, name)}
            />
          );
        })}
      </div>
      {!all && people.length > SHOWN ? (
        <Button size="sm" variant="light" onPress={() => setAll(true)}>
          {t("answer.showAll", { n: people.length })}
        </Button>
      ) : null}
    </SectionCard>
  );
}
