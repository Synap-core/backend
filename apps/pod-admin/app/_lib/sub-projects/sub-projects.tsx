"use client";

/**
 * The Sub-projects section of a project's page.
 *
 * This section renders ONE project's direct sub-projects so the reader can
 * open one, or add one. A sub-project is a project sitting inside this one
 * (founder model, 22 Dec 2026): `projects.get` carries the visible
 * `children`, and `projects.create` takes `parentProjectId`.
 *
 * States, one at a time: failed read (message + Retry, never an empty list),
 * none (ONE quiet invitation "Add a sub-project"), list (rows, each a door to
 * its own page, capped at {@link SUB_PROJECT_CAP} with "Show all"). The name
 * form opens only on the invitation; the one filled button is its Create.
 */
import { useState, type FormEvent } from "react";
import { Button, Input } from "@heroui/react";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { trpc } from "../../../lib/trpc";
import {
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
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
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  if (query.isLoading) return null;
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
  const shown = all ? children : children.slice(0, SUB_PROJECT_CAP);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || create.isPending) return;
    setFailed(false);
    setNote(null);
    try {
      const out = await create.mutateAsync({
        name: trimmed,
        parentProjectId: projectId,
      });
      if (out.status === "proposed") {
        setNote(t("sub.proposed"));
        setAdding(false);
        setName("");
        return;
      }
      void utils.projects.get.invalidate({ id: projectId });
      router.push(subProjectHref(out.projectId));
    } catch {
      setFailed(true);
    }
  };

  const form = adding ? (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex flex-wrap items-end gap-2"
      data-testid="sub-project-form"
    >
      <Input
        size="sm"
        autoFocus
        className="max-w-[18rem]"
        label={t("sub.name")}
        value={name}
        onValueChange={setName}
        maxLength={255}
      />
      <Button
        type="submit"
        size="sm"
        color="primary"
        radius="md"
        isLoading={create.isPending}
        isDisabled={name.trim() === ""}
      >
        {t("sub.create")}
      </Button>
      <Button
        size="sm"
        variant="light"
        radius="md"
        onPress={() => {
          setAdding(false);
          setName("");
          setFailed(false);
        }}
      >
        {t("sub.cancel")}
      </Button>
    </form>
  ) : (
    <Button
      size="sm"
      variant="light"
      radius="md"
      startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
      onPress={() => setAdding(true)}
    >
      {t("sub.add", { noun })}
    </Button>
  );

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
                  className="flex min-h-9 items-center rounded-md px-2 type-meta text-foreground/85 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <span className="truncate">{c.name}</span>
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
                  : t("sub.showAll", { n: children.length })}
              </Button>
            </div>
          )}
        </>
      )}
      <div>{form}</div>
      {failed && (
        <p role="alert" className="type-meta text-status-down">
          {t("sub.createFailed", { noun })}
        </p>
      )}
      {note && (
        <p role="status" className="type-meta text-foreground/65">
          {note}
        </p>
      )}
    </section>
  );
}
