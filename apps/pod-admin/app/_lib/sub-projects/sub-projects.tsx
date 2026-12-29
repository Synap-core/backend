"use client";

/**
 * The Sub-projects section of a project's page.
 *
 * This section renders ONE project's direct sub-projects so the reader can
 * open one, or add one. A sub-project is a project sitting inside this one
 * (founder model, 22 Dec 2026): `projects.get` carries the visible
 * `children` and whether the reader may edit this project (`mayEdit`, the
 * rule `projects.create` checks before it puts a sub-project inside), and
 * `projects.create` takes `parentProjectId`.
 *
 * States, one at a time: loading (one skeleton row in the section's shape),
 * failed read (message + Retry, never an empty list), none (ONE quiet
 * invitation "Add a sub-project", or nothing at all for a reader who may not
 * add one), list (rows, each a door to its own page with its status as a
 * mark, capped at {@link SUB_PROJECT_CAP} with "Show all"). The name form
 * opens only on the invitation; the one filled button is its Create. A name
 * the pod refuses as taken is said under the field, the name kept; a name
 * that already was a sub-project here opens that one and says so.
 */
import { useRef, useState, type FormEvent } from "react";
import { addToast, Button, Chip, Input } from "@heroui/react";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { trpc } from "../../../lib/trpc";
import {
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { personError, PROJECT_NAME_TAKEN, reasonCodeOf } from "../person-error";
import { SUB_PROJECT_CATALOGS } from "./copy";

export const SUB_PROJECT_CAP = 5;

export function subProjectHref(id: string): string {
  return `/projects/${encodeURIComponent(id)}`;
}

export function SubProjects({ projectId }: { projectId: string }) {
  const t = useT(SUB_PROJECT_CATALOGS);
  const locale = useConsoleLocale();
  const noun = resolveObjectNoun("sub_project", locale).toLowerCase();
  const nouns = resolveObjectNounPlural("sub_project", locale);
  const title = nouns;
  const router = useRouter();
  const utils = trpc.useUtils();
  const query = trpc.projects.get.useQuery(
    { id: projectId },
    { retry: false, staleTime: 30_000 }
  );
  const create = trpc.projects.create.useMutation();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [all, setAll] = useState(false);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [taken, setTaken] = useState<string | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  if (query.isLoading) {
    return (
      <section aria-label={title} data-testid="sub-projects" className="py-3">
        <ResourceRowSkeleton count={1} />
      </section>
    );
  }
  if (query.isError && !query.data) {
    return (
      <section aria-label={title} data-testid="sub-projects">
        <ResourceRowError
          message={t("sub.loadFailed", { nouns: nouns.toLowerCase() })}
          onRetry={() => void query.refetch()}
        />
      </section>
    );
  }

  const children = query.data?.children ?? [];
  // The same rule the pod checks on create: a reader who may not add one is
  // offered nothing to press (never a form that can only be refused).
  const mayAdd = query.data?.mayEdit === true;
  const shown = all ? children : children.slice(0, SUB_PROJECT_CAP);
  // Nothing to list and nothing to add: the section is left out.
  if (children.length === 0 && !mayAdd && !proposalId) return null;

  const close = () => {
    setAdding(false);
    setName("");
    setFailure(null);
    setTaken(null);
    // Focus goes back where the form opened, never to the page's body.
    requestAnimationFrame(() => addRef.current?.focus());
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || create.isPending) return;
    setFailure(null);
    setTaken(null);
    setProposalId(null);
    try {
      const out = await create.mutateAsync({
        name: trimmed,
        parentProjectId: projectId,
      });
      if (out.status === "proposed") {
        setProposalId("proposalId" in out ? out.proposalId : "");
        close();
        return;
      }
      void utils.projects.get.invalidate({ id: projectId });
      // The generated output types `status` as a string on every branch but
      // this one: the deduped branch is the one carrying `reusedProjectId`.
      if ("reusedProjectId" in out) {
        // Already a sub-project here: that one opens, and the person is told.
        addToast({
          title: t("sub.deduped", { name: out.name, noun }),
          color: "default",
        });
      }
      router.push(subProjectHref(out.projectId));
    } catch (err) {
      if (reasonCodeOf(err) === PROJECT_NAME_TAKEN) {
        // The name is kept and the field says why: another name is the fix.
        setTaken(trimmed);
        nameRef.current?.focus();
        return;
      }
      setFailure(personError(err, t("sub.createFailed", { noun })));
    }
  };

  const form = adding ? (
    <form
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
      className="flex flex-wrap items-start gap-2"
      data-testid="sub-project-form"
    >
      <Input
        ref={nameRef}
        size="sm"
        autoFocus
        className="max-w-[18rem]"
        label={t("sub.name")}
        value={name}
        onValueChange={(v) => {
          setName(v);
          if (taken !== null) setTaken(null);
        }}
        isInvalid={taken !== null}
        errorMessage={
          taken !== null ? t("sub.nameTaken", { name: taken }) : undefined
        }
        maxLength={255}
      />
      <Button
        type="submit"
        size="sm"
        color="primary"
        radius="md"
        isLoading={create.isPending}
        isDisabled={name.trim() === "" || taken !== null}
      >
        {t("sub.create")}
      </Button>
      <Button size="sm" variant="light" radius="md" onPress={close}>
        {t("sub.cancel")}
      </Button>
    </form>
  ) : mayAdd ? (
    <Button
      ref={addRef}
      size="sm"
      variant="light"
      radius="md"
      startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
      onPress={() => {
        setProposalId(null);
        setAdding(true);
      }}
    >
      {t("sub.add", { noun })}
    </Button>
  ) : null;

  return (
    <section
      aria-label={title}
      data-testid="sub-projects"
      className="flex flex-col gap-2 px-1 py-3"
    >
      {children.length > 0 && (
        <>
          <h2 className="type-caption font-medium text-foreground/70">
            {title}
          </h2>
          <ul className="flex flex-col">
            {shown.map((c) => (
              <li key={c.id}>
                <Link
                  href={subProjectHref(c.id)}
                  data-sub-project={c.id}
                  aria-label={t("sub.open", { name: c.name })}
                  className="flex min-h-9 items-center justify-between gap-2 rounded-md px-2 type-meta text-foreground/85 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <span className="truncate">{c.name}</span>
                  {c.status && (
                    <Chip
                      size="sm"
                      radius="sm"
                      variant="flat"
                      className="shrink-0 type-label"
                      data-sub-project-status={c.status}
                    >
                      {resolveStatusLabel(c.status, locale)}
                    </Chip>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          {children.length > SUB_PROJECT_CAP && (
            <div>
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => setAll(!all)}
              >
                {all
                  ? t("sub.showLess")
                  : t("sub.showAll", {
                      n: children.length,
                      nouns: nouns.toLowerCase(),
                    })}
              </Button>
            </div>
          )}
        </>
      )}
      {form && <div>{form}</div>}
      {failure && (
        <p role="alert" className="type-meta text-status-down">
          {failure}
        </p>
      )}
      {proposalId !== null && (
        <p role="status" className="type-meta text-foreground/65">
          {t("sub.proposed")}{" "}
          {proposalId && (
            <Link
              href={`/proposal/${encodeURIComponent(proposalId)}`}
              className="text-primary underline-offset-2 hover:underline"
            >
              {t("sub.review")}
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
