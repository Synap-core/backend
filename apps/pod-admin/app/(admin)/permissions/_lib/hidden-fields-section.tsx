"use client";

/**
 * A team role's hidden fields: the fields (`kind.field`) this role never sees.
 * At rest, the hidden ones as removable rows and one secondary button; "Hide a
 * field" opens a sheet (one rung away) where a kind, then one of its fields, is
 * chosen. The kinds and their fields are the pod's own (`profiles.list`,
 * `profiles.get`), named as stored. The whole list is replaced on every save
 * (`grantRoles.setHiddenFields`); when the pod could not queue the search and AI
 * recall refresh, the section says so.
 */
import {
  addToast,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
} from "@heroui/react";
import {
  formatFieldLabel,
  resolvePropertyLabel,
} from "@synap-core/types/property-render";
import { X } from "lucide-react";
import { useMemo, useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionTitle } from "../../components/section-title";

interface KindOption {
  slug: string;
  name: string;
}

type FieldDef = {
  slug: string;
  uiHints?: { displayName?: unknown; label?: unknown } | null;
};

const splitSpec = (spec: string) => {
  const dot = spec.indexOf(".");
  return dot < 1
    ? { kind: spec, field: "" }
    : { kind: spec.slice(0, dot), field: spec.slice(dot + 1) };
};

/** The fields of one kind, read once per kind and shared by the rows and the sheet. */
function useKindFields(kind: string | null) {
  return trpc.profiles.get.useQuery(
    { identifier: kind ?? "" },
    { enabled: kind !== null, staleTime: 60_000 }
  );
}

function HiddenRow({
  spec,
  kinds,
  editable,
  busy,
  onRemove,
}: {
  spec: string;
  kinds: readonly KindOption[];
  editable: boolean;
  busy: boolean;
  onRemove: () => void;
}) {
  const tr = useT(ROLES_CATALOGS);
  const { kind, field } = splitSpec(spec);
  const read = useKindFields(kind);
  const def = ((read.data?.effectiveProperties ?? []) as FieldDef[]).find(
    (p) => p.slug === field
  );
  const fieldName = def ? resolvePropertyLabel(def) : formatFieldLabel(field);
  const kindName = kinds.find((k) => k.slug === kind)?.name ?? kind;
  return (
    <li className="flex items-center justify-between gap-3 rounded-lg border border-divider px-3 py-2">
      <span className="min-w-0 truncate type-body">
        {fieldName}
        <span className="type-meta text-foreground/65"> · {kindName}</span>
      </span>
      {editable ? (
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          isDisabled={busy}
          aria-label={tr("team.hidden.remove", {
            field: fieldName,
            kind: kindName,
          })}
          onPress={onRemove}
        >
          <X aria-hidden className="h-4 w-4" />
        </Button>
      ) : null}
    </li>
  );
}

function HideSheet({
  kinds,
  roleName,
  already,
  isSaving,
  onClose,
  onPick,
}: {
  kinds: readonly KindOption[];
  roleName: string;
  already: readonly string[];
  isSaving: boolean;
  onClose: () => void;
  onPick: (spec: string) => void;
}) {
  const tr = useT(ROLES_CATALOGS);
  const [kind, setKind] = useState<string | null>(null);
  const [field, setField] = useState<string | null>(null);
  const read = useKindFields(kind);
  const options = useMemo(
    () =>
      ((read.data?.effectiveProperties ?? []) as FieldDef[])
        .filter((p) => !already.includes(`${kind}.${p.slug}`))
        .map((p) => ({ slug: p.slug, name: resolvePropertyLabel(p) })),
    [read.data, already, kind]
  );
  return (
    <Modal isOpen onClose={onClose} size="md">
      <ModalContent>
        <ModalHeader>
          {tr("team.hidden.addTitle", { role: roleName })}
        </ModalHeader>
        <ModalBody className="gap-3">
          <Select
            label={tr("team.hidden.kind")}
            selectedKeys={kind ? [kind] : []}
            onSelectionChange={(keys) => {
              setKind((Array.from(keys)[0] as string | undefined) ?? null);
              setField(null);
            }}
          >
            {kinds.map((k) => (
              <SelectItem key={k.slug}>{k.name}</SelectItem>
            ))}
          </Select>
          {kind && read.isLoading ? <ResourceRowSkeleton count={1} /> : null}
          {kind && read.isError ? (
            <ResourceRowError
              compact
              message={tr("team.hidden.fieldsFailed")}
              onRetry={() => void read.refetch()}
            />
          ) : null}
          {kind && read.isSuccess && options.length === 0 ? (
            <p className="type-meta text-foreground/65">
              {tr("team.hidden.noFields")}
            </p>
          ) : null}
          {kind && read.isSuccess && options.length > 0 ? (
            <Select
              label={tr("team.hidden.field")}
              selectedKeys={field ? [field] : []}
              onSelectionChange={(keys) =>
                setField((Array.from(keys)[0] as string | undefined) ?? null)
              }
            >
              {options.map((o) => (
                <SelectItem key={o.slug}>{o.name}</SelectItem>
              ))}
            </Select>
          ) : null}
        </ModalBody>
        <ModalFooter>
          <Button variant="light" radius="md" onPress={onClose}>
            {tr("team.hidden.cancel")}
          </Button>
          <Button
            color="primary"
            radius="md"
            isLoading={isSaving}
            isDisabled={!kind || !field}
            onPress={() => kind && field && onPick(`${kind}.${field}`)}
          >
            {tr("team.hidden.confirm")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export function HiddenFieldsSection({
  roleId,
  roleName,
  cannotSee,
  isOwner,
  canManage,
  kinds,
  kindsLoading,
  kindsFailed,
  onRetryKinds,
}: {
  roleId: string;
  roleName: string;
  cannotSee: readonly string[];
  isOwner: boolean;
  canManage: boolean;
  kinds: readonly KindOption[];
  kindsLoading: boolean;
  kindsFailed: boolean;
  onRetryKinds: () => void;
}) {
  const tr = useT(ROLES_CATALOGS);
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [notRefreshed, setNotRefreshed] = useState(false);
  const save = trpc.grantRoles.setHiddenFields.useMutation({
    onSuccess: (saved) => {
      setNotRefreshed(!saved.reindex.queued);
      setOpen(false);
      void utils.grantRoles.list.invalidate();
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: tr("team.saveFailed"),
        description: readableError(e?.message),
        color: "danger",
      });
    },
  });
  const write = (next: string[]) =>
    save.mutate({ id: roleId, cannotSee: next });

  return (
    <section
      aria-label={tr("team.hidden.title")}
      className="mb-8 flex flex-col gap-3"
    >
      <SectionTitle as="h2" title={tr("team.hidden.title")} />
      {isOwner ? (
        <p className="type-meta text-foreground/65">
          {tr("team.hidden.owner")}
        </p>
      ) : (
        <>
          {kindsFailed ? (
            <ResourceRowError
              message={tr("team.kinds.failed")}
              onRetry={onRetryKinds}
            />
          ) : kindsLoading ? (
            <ResourceRowSkeleton count={2} />
          ) : cannotSee.length === 0 ? (
            <p className="type-meta text-foreground/65">
              {tr("team.hidden.none")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {cannotSee.map((spec) => (
                <HiddenRow
                  key={spec}
                  spec={spec}
                  kinds={kinds}
                  editable={canManage}
                  busy={save.isPending}
                  onRemove={() => write(cannotSee.filter((s) => s !== spec))}
                />
              ))}
            </ul>
          )}
          {notRefreshed ? (
            <p role="alert" className="type-meta text-status-down">
              {tr("team.hidden.notRefreshed")}
            </p>
          ) : null}
          {canManage && !kindsFailed && !kindsLoading ? (
            <div>
              <Button
                size="sm"
                variant="flat"
                radius="md"
                onPress={() => setOpen(true)}
              >
                {tr("team.hidden.add")}
              </Button>
            </div>
          ) : null}
          {open ? (
            <HideSheet
              kinds={kinds}
              roleName={roleName}
              already={cannotSee}
              isSaving={save.isPending}
              onClose={() => setOpen(false)}
              onPick={(spec) => write([...cannotSee, spec])}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
