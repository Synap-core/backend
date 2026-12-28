"use client";

/**
 * The two ways a kind's page makes the next move (concept d5b0277c §5): a
 * short "New ‹kind›" sheet for a kind (the first record is the first value)
 * and "Mark someone as a ‹role›" for a role (a role is worn, never made).
 * Each goes through the governed door that already exists (`entities.create`,
 * `entities.attachFacet`); an agent-or-gated write that answers `proposed`
 * is success and said so, never retried.
 */

import { Input, addToast } from "@heroui/react";
import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { personError } from "../../../_lib/person-error";
import { openPath } from "../../../open/open-shell";
import { FormModal } from "../../components/form-modal";
import {
  ResourceRowEmpty,
  ResourceRowError,
} from "../../components/resource-row";
import { kindsT } from "./copy";

/** Results the picker lists; the search narrows it, never a second page. */
export const MARK_RESULTS = 8;
const SEARCH_DELAY_MS = 250;

export function NewRecordSheet({
  slug,
  name,
  workspaceId,
  onClose,
}: {
  slug: string;
  name: string;
  /** The space it is made from (its Home, or the kind's page opened in it). */
  workspaceId?: string;
  onClose: () => void;
}) {
  const t = kindsT();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = trpc.entities.create.useMutation({
    // The caller's lens, never a pin: a pod-wide kind stays pod-wide.
    ...(workspaceId ? { trpc: { context: { workspaceId } } } : {}),
    onSuccess: (out) => {
      void utils.entities.adminList.invalidate();
      void utils.entities.adminListProfiles.invalidate();
      void utils.entities.countByProfileAll.invalidate();
      void utils.lifecycle.board.invalidate();
      onClose();
      const id = (out as { entity?: { id?: string } | null }).entity?.id;
      if (id) router.push(openPath("entity", id));
      else addToast({ title: t("new.proposed", { name }), color: "default" });
    },
    onError: (err) => setError(t("new.failed", { reason: personError(err) })),
  });
  return (
    <FormModal
      title={t("new.title", { name })}
      submitLabel={t("new.create")}
      isPending={create.isPending}
      canSubmit={title.trim().length > 0}
      error={error}
      onClose={onClose}
      onSubmit={() => {
        setError(null);
        create.mutate({ profileSlug: slug, title: title.trim() });
      }}
    >
      <Input
        autoFocus
        label={t("new.field")}
        value={title}
        onValueChange={setTitle}
        size="sm"
        radius="md"
        variant="bordered"
      />
    </FormModal>
  );
}

export function MarkSheet({
  slug,
  name,
  workspaceId,
  onClose,
}: {
  slug: string;
  name: string;
  /** The space the role is worn in; none leaves the pod's own rule. */
  workspaceId?: string;
  onClose: () => void;
}) {
  const t = kindsT();
  const utils = trpc.useUtils();
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setQuery(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(id);
  }, [typed]);
  const found = trpc.entities.adminList.useQuery(
    { search: query, limit: MARK_RESULTS, offset: 0 },
    { enabled: query.length > 0, retry: false, staleTime: 15_000 }
  );
  const attach = trpc.entities.attachFacet.useMutation({
    onSuccess: (out) => {
      void utils.lifecycle.board.invalidate();
      void utils.entities.adminList.invalidate();
      const status = (out as { status?: string }).status;
      addToast({
        title:
          status === "proposed"
            ? t("new.proposed", { name })
            : t("mark.done", { name }),
        color: "default",
      });
      onClose();
    },
    onError: (err) => setError(t("mark.failed", { reason: personError(err) })),
  });
  return (
    <FormModal
      title={t("mark.title", { name })}
      submitLabel={t("mark.attach")}
      isPending={attach.isPending}
      canSubmit={picked !== null}
      error={error}
      onClose={onClose}
      onSubmit={() => {
        if (!picked) return;
        setError(null);
        attach.mutate({
          entityId: picked,
          profileSlug: slug,
          ...(workspaceId ? { workspaceId } : {}),
        });
      }}
    >
      <Input
        autoFocus
        aria-label={t("mark.search")}
        placeholder={t("mark.search")}
        value={typed}
        onValueChange={setTyped}
        size="sm"
        radius="md"
        variant="bordered"
        startContent={<Search size={14} className="text-foreground/40" />}
      />
      {query.length > 0 &&
        (found.isError ? (
          <ResourceRowError
            compact
            message={t("mark.searchFailed")}
            onRetry={() => void found.refetch()}
            retrying={found.isFetching}
          />
        ) : !found.data ? null : found.data.items.length === 0 ? (
          <ResourceRowEmpty message={t("mark.none")} />
        ) : (
          <ul
            role="radiogroup"
            aria-label={t("mark.search")}
            className="flex flex-col"
          >
            {found.data.items.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={picked === r.id}
                  onClick={() => setPicked(r.id)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left type-caption hover:bg-foreground/[0.05] aria-checked:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {r.title?.trim() || t("records.untitled")}
                  </span>
                  <span className="shrink-0 type-meta text-foreground/55">
                    {r.profileSlug}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ))}
    </FormModal>
  );
}
