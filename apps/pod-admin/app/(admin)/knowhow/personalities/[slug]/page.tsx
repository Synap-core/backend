"use client";

/**
 * `/knowhow/personalities/[slug]` — one personality, its home (founder, 10
 * Dec 2026): its words (the instructions an agent wears), the skills it loads
 * and the rules it follows (doors to their pages), what it reads first, the
 * tools it prefers (a preference, never a grant) and how deep it thinks (a
 * hint, never a model). One lock line says what it cannot do: it never
 * changes access; an agent's role decides that (Permissions).
 *
 * Read: `personalities.get({ slug })` (the pod-wide one or the reader's own,
 * theirs first); the skills it names resolve against every skill the reader
 * can see (`useAllSkills`); space names from `workspaces.list`. Who holds it
 * and which playbook steps name it: `personalities.usedBy` (lane W5a,
 * backend#1848), in the rail. Edit and Archive for whoever may write it
 * (`mine`: their own, or a pod admin on everyone's).
 */

import { Button } from "@heroui/react";
import { Lock, ChevronRight, Pencil, Workflow } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  resolveObjectNoun,
  resolveToolLabel,
} from "@synap-core/types/vocabulary";
import { agentHref, navHref } from "../../../../../lib/console-nav";
import { navWord } from "../../../components/copy";
import { readableError } from "../../../../../lib/format";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../../lib/open-in";
import { trpc } from "../../../../../lib/trpc";
import { ContentBody } from "../../../../_lib/object/content/content-block";
import { prepareContent } from "../../../../_lib/object/content/markdown-model";
import { FactsGrid, type Fact } from "../../../../_lib/object/facts-grid";
import { loadFailure } from "../../../../_lib/object/load-failure";
import { AgentMark } from "../../../../_lib/object/provenance-chips";
import { consoleFrame } from "../../../../_lib/object/views/object-frame";
import { ConfirmModal } from "../../../components/confirm-modal";
import {
  ResourceRow,
  ResourceRowError,
} from "../../../components/resource-row";
import { PersonalityForm } from "../../_lib/personality-form";
import { useAllSkills } from "../../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS } from "../../../../_lib/knowhow/copy";
import {
  knowhowHref,
  personalityParts,
  tierKeyOf,
  type KnowhowSkillSource,
  type PersonalityPart,
} from "../../../../_lib/knowhow/knowhow-model";

const FRAME = consoleFrame({
  get label() {
    return navWord("personalities");
  },
  href: navHref("personalities"),
});

const CHIP =
  "inline-flex items-center rounded-md px-2 py-0.5 text-[12.5px] ring-1 ring-inset ring-foreground/10";
const DOOR = `${CHIP} hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`;

export default function PersonalityPage() {
  const t = useT(KNOWHOW_CATALOGS);
  const { slug: raw } = useParams<{ slug: string }>();
  const slug = decodeURIComponent(raw);
  const query = trpc.personalities.get.useQuery({ slug }, { retry: false });
  const router = useRouter();
  const utils = trpc.useUtils();
  const [dialog, setDialog] = useState<"edit" | "archive" | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const archive = trpc.personalities.archive.useMutation({
    onSuccess: async () => {
      await utils.personalities.list.invalidate();
      router.push(navHref("personalities"));
    },
    onError: (err) =>
      setRefusal(readableError(err.message) ?? t("personality.archiveFailed")),
  });
  const skills = useAllSkills({ includeExpired: true });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  // A document or a record it reads first, named by the pod's one resolver
  // (user-floored): its door says where it goes.
  const refs = (query.data?.contextRefs ?? []).filter(
    (r) => r.kind !== "space"
  );
  const resolved = trpc.useQueries((q) =>
    refs.map((r) =>
      q.diagnose.resolveOpen({ id: r.id }, { staleTime: 60_000, retry: false })
    )
  );

  // Who uses it (lane W5a): the agents holding it, the playbook steps naming it.
  const usage = trpc.personalities.usedBy.useQuery(
    { slug },
    { enabled: Boolean(query.data), staleTime: 30_000, retry: false }
  );

  if (query.isLoading) return FRAME.loading(t("personality.loading"));
  const p = query.data;
  const failure = loadFailure(query.error, "Personality", {
    titles: { notFound: t("personality.notFound") },
    notFound: t("personality.notFound.hint"),
  });
  if (failure || !p || p.archived) {
    return FRAME.failure({
      kind: "personality",
      id: slug,
      failure: failure ?? {
        title: t("personality.notFound"),
        message: t("personality.notFound.hint"),
        chip: t("personality.notFound"),
      },
    });
  }

  const known = skills.skills as readonly KnowhowSkillSource[] | null;
  const parts = known ? personalityParts(p, known) : null;
  const doors = (list: readonly PersonalityPart[], kind: "skill" | "rule") =>
    list.map((part) => (
      <Link
        key={part.id}
        href={knowhowHref("admin", kind, part.id)}
        className={DOOR}
      >
        {part.name}
      </Link>
    ));
  const spaceName = (id: string) =>
    (spaces.data ?? []).find((s) => s.id === id)?.name;
  const refName = new Map(
    refs.flatMap((r, i) => {
      const name = resolved[i]?.data?.displayName?.trim();
      return name ? [[r.id, name] as const] : [];
    })
  );
  const context = p.contextRefs.map((ref) =>
    ref.kind === "space" ? (
      <Link
        key={`${ref.kind}:${ref.id}`}
        href={`${navHref("spaces")}/${encodeURIComponent(ref.id)}`}
        className={DOOR}
      >
        {spaceName(ref.id) ?? t("personality.context.space")}
      </Link>
    ) : (
      <a
        key={`${ref.kind}:${ref.id}`}
        href={
          openIn({
            kind: "object",
            objectKind: ref.kind === "document" ? "document" : "entity",
            id: ref.id,
          }).href
        }
        className={DOOR}
      >
        {refName.get(ref.id) ??
          (ref.kind === "document"
            ? t("personality.context.document")
            : t("personality.context.entity"))}
      </a>
    )
  );
  const tierKey = tierKeyOf(p.modelTier);

  // A fact with no value is noise (facts-grid): each is drawn only when set.
  const chips = (nodes: ReactNode[]) => (
    <span className="flex flex-wrap gap-1.5">{nodes}</span>
  );
  const facts: Fact[] = [
    ...(parts && parts.skills.length > 0
      ? [
          {
            label: t("personality.skills"),
            value: chips(doors(parts.skills, "skill")),
          },
        ]
      : []),
    ...(parts && parts.rules.length > 0
      ? [
          {
            label: t("personality.rules"),
            value: chips(doors(parts.rules, "rule")),
          },
        ]
      : []),
    ...(context.length > 0
      ? [{ label: t("personality.readsFirst"), value: chips(context) }]
      : []),
    ...(p.toolEmphasis.length > 0
      ? [
          {
            label: t("personality.prefers"),
            value: chips(
              p.toolEmphasis.map((tool) => (
                <span key={tool} className={CHIP}>
                  {resolveToolLabel(tool, "imperative")}
                </span>
              ))
            ),
          },
        ]
      : []),
    ...(tierKey
      ? [{ label: t("personality.thinking"), value: t(tierKey) }]
      : []),
  ];

  const page = FRAME.object({
    header: {
      kind: "personality",
      // Only me is the exception: a pod-wide one says its noun alone.
      ...(p.scope === "person"
        ? {
            noun: `${resolveObjectNoun("personality")} · ${t("personality.onlyYou")}`,
          }
        : {}),
      title: p.name,
      summary: p.description ?? undefined,
      breadcrumb: FRAME.breadcrumb?.(p.name),
      ...(p.mine
        ? {
            secondaryActions: (
              <>
                <Button
                  size="sm"
                  radius="md"
                  variant="flat"
                  startContent={<Pencil className="h-3.5 w-3.5" aria-hidden />}
                  onPress={() => setDialog("edit")}
                >
                  {t("edit.edit")}
                </Button>
                <Button
                  size="sm"
                  radius="md"
                  variant="light"
                  onPress={() => {
                    setRefusal(null);
                    setDialog("archive");
                  }}
                >
                  {t("personality.archive")}
                </Button>
              </>
            ),
          }
        : {}),
    },
    // Its words lead, then what it carries (the approved order): the facts
    // are drawn in the body, after the words, not above them.
    children: (
      <div className="flex flex-col gap-5">
        <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-foreground/80">
          <Lock className="h-3.5 w-3.5 text-foreground/55" aria-hidden />
          {t("personality.lock")}
          <Link
            href={navHref("whoCan")}
            className="inline-flex items-center gap-0.5 rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("personality.roles")}
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </p>
        <section className="flex flex-col gap-2">
          <h2 className="text-[13px] font-medium text-foreground">
            {t("personality.words")}
          </h2>
          {p.instructions.trim() ? (
            <ContentBody
              prepared={prepareContent(p.instructions, "markdown")}
            />
          ) : (
            <p className="text-[12.5px] text-foreground/65">
              {t("personality.noWords")}
            </p>
          )}
        </section>
        {skills.isError && (
          // A failed read is never "carries nothing".
          <ResourceRowError
            message={t("skills.failed")}
            onRetry={skills.refetch}
          />
        )}
        <FactsGrid facts={facts} columns={2} />
        {parts && parts.unknown.length > 0 && (
          <p className="text-[12px] text-foreground/65">
            {t("personality.unknown", { n: parts.unknown.length })}
          </p>
        )}
      </div>
    ),
    rail: (
      <UsedBy
        agents={usage.data?.agents ?? []}
        steps={usage.data?.playbookSteps ?? []}
        failed={usage.isError}
        onRetry={() => void usage.refetch()}
      />
    ),
    advanced: { ids: [{ label: t("id.loadsBy"), value: p.slug }], raw: p },
  });
  return (
    <>
      {page}
      {dialog === "edit" && (
        <PersonalityForm personality={p} onClose={() => setDialog(null)} />
      )}
      <ConfirmModal
        isOpen={dialog === "archive"}
        onClose={() => setDialog(null)}
        onConfirm={() => archive.mutate({ slug: p.slug, scope: p.scope })}
        title={t("personality.archiveTitle", { name: p.name })}
        consequence={t("personality.archiveWhy")}
        confirmLabel={t("personality.archive")}
        confirmColor="warning"
        isPending={archive.isPending}
      >
        {refusal && <p className="text-[12.5px] text-status-down">{refusal}</p>}
      </ConfirmModal>
    </>
  );
}

/**
 * The rail: the agents that hold it (its default ones marked) and the
 * playbook steps that name it, each a door to its own page. A section with
 * nothing is omitted; a failed read says so with Retry, never "nobody".
 */
function UsedBy({
  agents,
  steps,
  failed,
  onRetry,
}: {
  agents: ReadonlyArray<{
    agentUserId: string;
    name: string | null;
    /** A person's own Synap AI: drawn as the AI tile. */
    synapAi?: true;
    isDefault: boolean;
    /** An agent that connects is sent its default when it starts work. */
    delivery: "turn" | "connects";
    /** Its words can never be sent to it. */
    personalityTooLong?: true;
  }>;
  /** `stageKey` null: the process's own runner names it, not one step. */
  steps: ReadonlyArray<{
    playbookId: string;
    playbookName: string;
    stageKey: string | null;
    stageName: string | null;
  }>;
  failed: boolean;
  onRetry: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  if (failed)
    return (
      <ResourceRowError
        message={t("personality.usageFailed")}
        onRetry={onRetry}
      />
    );
  if (agents.length === 0 && steps.length === 0) return null;
  return (
    <div className="flex flex-col gap-5">
      {agents.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h2 className="text-[13px] font-medium text-foreground">
            {t("personality.usedBy")}
          </h2>
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {agents.map((a) => {
              const name = a.name?.trim() || t("personality.unnamedAgent");
              return (
                <ResourceRow
                  key={a.agentUserId}
                  leading={
                    <AgentMark name={name} size="sm" ai={Boolean(a.synapAi)} />
                  }
                  primary={name}
                  // Only the default is marked: taking it on is the usual case.
                  secondary={
                    !a.isDefault
                      ? undefined
                      : a.delivery === "connects"
                        ? `${t("personality.default")} · ${t(a.personalityTooLong ? "mark.tooLong" : "reaches.sentAtStart")}`
                        : t("personality.default")
                  }
                  onSelect={() => router.push(agentHref(a.agentUserId))}
                />
              );
            })}
          </div>
        </section>
      )}
      {steps.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h2 className="text-[13px] font-medium text-foreground">
            {t("personality.steps")}
          </h2>
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {steps.map((step) => (
              <ResourceRow
                key={`${step.playbookId}:${step.stageKey ?? ""}`}
                Icon={Workflow}
                primary={step.stageName?.trim() || step.playbookName}
                secondary={
                  step.stageName?.trim() ? step.playbookName : undefined
                }
                onSelect={() =>
                  router.push(
                    `${navHref("processes")}/${encodeURIComponent(step.playbookId)}`
                  )
                }
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
