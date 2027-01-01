"use client";

/**
 * `/knowhow/personalities/[slug]` — one personality, its home (founder, 10
 * Dec 2026): the skills it loads and the rules it brings (a row each, a door
 * to its page, how it is delivered; "Add" opens the form on that picker), its
 * words (the instructions an agent wears), what it reads first, the tools it
 * prefers (a preference, never a grant) and how deep it thinks (a hint, never
 * a model). In the rail, its agents (a filled dot for the default, a ring for
 * "can also be", as on the Personalities list) and one lock line: it never changes access;
 * an agent's role decides that (Permissions).
 *
 * Read: `personalities.get({ slug })` (the pod-wide one or the reader's own,
 * theirs first); the skills it names resolve against every skill the reader
 * can see (`useAllSkills`), their delivery from `knowhow.overview`; space names from `workspaces.list`. Who holds it
 * and which playbook steps name it: `personalities.usedBy` (lane W5a,
 * backend#1848), in the rail. Edit and Archive for whoever may write it
 * (`mine`: their own, or a pod admin on everyone's).
 */

import { Button } from "@heroui/react";
import { Lock, ChevronRight, Pencil, Plus, Workflow } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  resolveActionLabel,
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
import { ListCard } from "../../../components/list-page";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { PersonalityForm } from "../../_lib/personality-form";
import { holdOf } from "../../_lib/personality-wearers";
import { AddAgentMenu, useWearing } from "../../_lib/wearing";
import {
  WriteRefusal,
  writeRefusalDetail,
} from "../../../../_lib/receipt/write-refusal";
import { useAllSkills } from "../../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS } from "../../../../_lib/knowhow/copy";
import {
  knowhowHref,
  personalityParts,
  tierKeyOf,
  whereKeyOf,
  type KnowhowSkillSource,
} from "../../../../_lib/knowhow/knowhow-model";
import type { Hold } from "../../../../_lib/knowhow/agent-personality-writes";
import { HoldMark } from "../../../../_lib/knowhow/hold-mark";
import {
  CappedRows,
  RuleLine,
  SkillLine,
  useWhereLabel,
} from "../../../../_lib/knowhow/knowhow-parts";
import {
  approvedByIdOf,
  ruleSkillIsOff,
  rulesOf,
} from "../../../../_lib/knowhow/rules-model";
import { useKnowhowOverview } from "../../../../_lib/knowhow/use-knowhow-overview";
import { objectViewsT } from "../../../../_lib/object/views/copy";
import { useConsoleRole } from "../../../components/side-nav-role";

const FRAME = consoleFrame({
  get label() {
    return navWord("personalities");
  },
  href: navHref("personalities"),
});

const CHIP =
  "inline-flex items-center rounded-md px-2 py-0.5 type-meta ring-1 ring-inset ring-foreground/10";
const DOOR = `${CHIP} hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`;

/** The rows each "Used by" section shows before "Show all". */
const USED_BY_SHOWN = 8;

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
  const overview = useKnowhowOverview();
  const role = useConsoleRole();
  const whereOf = useWhereLabel(spaces.data);
  const [adding, setAdding] = useState<"skills" | "rules" | null>(null);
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
  const wearing = useWearing();
  const held = usage.data?.agents;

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
  const rules = rulesOf(known ?? []);
  const approvedById = approvedByIdOf(known ?? []);
  const delivery = new Map(
    (overview.data?.items ?? []).map((item) => [item.id, item.delivery])
  );
  const skillRows = (parts?.skills ?? []).map((part) => (
    <SkillLine
      key={part.id}
      row={{ ...part, delivery: delivery.get(part.id) ?? null, when: null }}
      href={knowhowHref("admin", "skill", part.id)}
    />
  ));
  const ruleRows = (parts?.rules ?? []).flatMap((part) => {
    const rule = rules.find((r) => r.id === part.id);
    return rule
      ? [
          <RuleLine
            key={rule.id}
            rule={rule}
            where={whereOf(whereKeyOf(rule))}
            href={knowhowHref("admin", "rule", rule.id)}
            delivery={delivery.get(rule.id) ?? null}
            skillOff={ruleSkillIsOff(rule, approvedById)}
            renewable={role === "admin"}
          />,
        ]
      : [];
  });
  // One section per kind. With nothing in it, it is drawn only for who can
  // fill it (`rules/ui-composition` §2).
  const carried = (
    key: "skills" | "rules",
    title: string,
    empty: string,
    rows: ReactNode[]
  ) =>
    p.mine || rows.length > 0 || skills.isLoading || skills.isError ? (
      <ListCard
        title={title}
        count={known ? rows.length : null}
        loading={skills.isLoading}
        isError={skills.isError}
        onRetry={skills.refetch}
        errorMessage={t(key === "skills" ? "skills.failed" : "rules.failed")}
        rowCount={rows.length}
        emptyMessage={empty}
        skeletonRows={2}
        actions={
          p.mine ? (
            <Button
              size="sm"
              radius="md"
              variant="light"
              className="text-primary"
              startContent={<Plus className="h-3.5 w-3.5" aria-hidden />}
              aria-label={t("personality.addTo", { list: title })}
              onPress={() => setAdding(key)}
            >
              {resolveActionLabel("add")}
            </Button>
          ) : undefined
        }
      >
        <div className="-mx-2 divide-y divide-foreground/[0.05]">{rows}</div>
      </ListCard>
    ) : null;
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
    // The approved order: what it carries, then its words.
    children: (
      <div className="flex flex-col gap-5">
        {carried(
          "skills",
          t("personality.pickSkills"),
          t("personality.noSkills"),
          skillRows
        )}
        {carried(
          "rules",
          t("personality.pickRules"),
          t("personality.noRules"),
          ruleRows
        )}
        <section className="flex flex-col gap-2">
          <h2 className="type-caption font-medium text-foreground">
            {t("personality.words")}
          </h2>
          {p.instructions.trim() ? (
            <ContentBody
              prepared={prepareContent(p.instructions, "markdown")}
            />
          ) : (
            <p className="type-meta text-foreground/65">
              {t("personality.noWords")}
            </p>
          )}
        </section>
        <FactsGrid facts={facts} columns={2} />
        {parts && parts.unknown.length > 0 && (
          <p className="type-meta text-foreground/65">
            {t("personality.unknown", { n: parts.unknown.length })}
          </p>
        )}
      </div>
    ),
    rail: (
      <div className="flex flex-col gap-5">
        <UsedBy
          agents={held}
          steps={usage.data?.playbookSteps ?? []}
          failed={usage.isError}
          onRetry={() => void usage.refetch()}
          add={
            held && (
              <AddAgentMenu
                name={p.name}
                slug={p.slug}
                own={wearing.own}
                holdOfOwn={(id) => holdOf(held, id)}
                defaultOf={wearing.defaultOf}
                pending={wearing.writes.pending}
                onChange={(id: string, to: Hold) =>
                  wearing.change(p, held, id, to)
                }
              />
            )
          }
          refusal={
            wearing.writes.failed && (
              <WriteRefusal
                focus
                title={objectViewsT()("agent.pers.writeFailed")}
                detail={writeRefusalDetail(wearing.writes.failed)}
              />
            )
          }
        />
        <p className="flex flex-wrap items-center gap-2 type-meta text-foreground/80">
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
      </div>
    ),
    advanced: { ids: [{ label: t("id.loadsBy"), value: p.slug }], raw: p },
  });
  return (
    <>
      {page}
      {dialog === "edit" && (
        <PersonalityForm personality={p} onClose={() => setDialog(null)} />
      )}
      {adding && (
        <PersonalityForm
          personality={p}
          only={adding}
          onClose={() => setAdding(null)}
        />
      )}
      <ConfirmModal
        isOpen={dialog === "archive"}
        onClose={() => setDialog(null)}
        onConfirm={() => archive.mutate({ slug: p.slug, scope: p.scope })}
        title={t("personality.archiveTitle", { name: p.name })}
        consequence={t("personality.archiveWhy")}
        confirmLabel={t("personality.archive")}
        confirmColor="danger"
        isPending={archive.isPending}
      >
        {refusal && <p className="type-meta text-status-down">{refusal}</p>}
      </ConfirmModal>
    </>
  );
}

/**
 * The rail: the agents that hold it (● default, ○ can also be), with "Add"
 * ("No agent yet" when none), and the playbook steps that name it (omitted
 * when none), each a door to its own page. Unread agents are a skeleton and a
 * failed read says so with Retry, never "nobody".
 */
function UsedBy({
  agents,
  steps,
  failed,
  onRetry,
  add,
  refusal,
}: {
  /** Undefined while unread. */
  agents?: ReadonlyArray<{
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
  add: ReactNode;
  refusal: ReactNode;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const tv = objectViewsT();
  const router = useRouter();
  if (failed)
    return (
      <ResourceRowError
        message={t("personality.usageFailed")}
        onRetry={onRetry}
      />
    );
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-1.5">
        <h2 className="type-caption font-medium text-foreground">
          {t("personality.usedBy")}
        </h2>
        {refusal}
        {!agents ? (
          <ResourceRowSkeleton count={2} />
        ) : agents.length === 0 ? (
          <p className="type-meta text-foreground/65">
            {t("personality.noAgent")}
          </p>
        ) : (
          <CappedRows
            rows={agents}
            cap={USED_BY_SHOWN}
            render={(a) => {
              const name = a.name?.trim() || t("personality.unnamedAgent");
              return (
                <ResourceRow
                  key={a.agentUserId}
                  leading={
                    <AgentMark name={name} size="sm" ai={Boolean(a.synapAi)} />
                  }
                  primary={name}
                  // An agent that connects is sent its default at start.
                  secondary={
                    a.isDefault && a.delivery === "connects"
                      ? t(
                          a.personalityTooLong
                            ? "mark.tooLong"
                            : "reaches.sentAtStart"
                        )
                      : undefined
                  }
                  marks={
                    <HoldMark
                      hold={a.isDefault ? "default" : "also"}
                      word={
                        a.isDefault
                          ? t("personality.default")
                          : tv("agent.pers.canAlso")
                      }
                    />
                  }
                  onSelect={() => router.push(agentHref(a.agentUserId))}
                />
              );
            }}
          />
        )}
        {add && <div>{add}</div>}
      </section>
      {steps.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h2 className="type-caption font-medium text-foreground">
            {t("personality.steps")}
          </h2>
          <CappedRows
            rows={steps}
            cap={USED_BY_SHOWN}
            render={(step) => (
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
            )}
          />
        </section>
      )}
    </div>
  );
}
