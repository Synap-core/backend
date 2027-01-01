"use client";

/**
 * "Create its page" (founder, 30 Dec 2026): the floating button of an object
 * no page was chosen for, where the way to its page would be. An icon at rest,
 * its words on hover and focus. It opens at most two rows:
 *
 *   Make a page           the pod's "Make a surface" playbook, opened for this
 *                         object (`?subject=`). Found by the key its template
 *                         gave it; a pod without it has no such row.
 *   Use an existing one   the Home picker (`scope-home`), for what it serves:
 *                         a space, a project, a goal. No other object has a
 *                         picker of pages yet, so it has no such row.
 *
 * A view has its own way to pick what draws it (`pickLook`, handed over by its
 * page: its renderers): the button opens that one, with no menu of its own.
 * A document has no button: the switch after its title invites to make a page
 * from it (`personalize/document-switch.tsx`).
 *
 * Only for a person who may give this object a look: the check every look
 * picker makes before the attach door makes it again (`homeWriteAccess`).
 * With no row to offer, or before both reads answered, there is no button.
 */
import type { ReactElement, ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { LayoutTemplate } from "lucide-react";
import { isOpenableAnchorKind } from "@synap-core/types/surfaces";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { useConsoleRole } from "../../../(admin)/components/side-nav-role";
import type { SurfaceAnchorHostType } from "../../../open/open-params";
import { homeWriteAccess, type SurfaceHomeOwner } from "../../scope-home/model";
import {
  HomePicker,
  useHomeControl,
  type HomeScope,
} from "../../scope-home/scope-home";
import type { HostedAnchor } from "../anchor-identity";
import { SUBJECT_PARAM, handedValue } from "./handed-object";
import { en, fr } from "./versions-copy";

const CATALOGS = { en, fr };

/** The key "Make a surface" has in its template, on every pod that has it. */
const MAKE_A_PAGE = "make-a-surface";

/** What the Home picker has words for. */
const PICKED: readonly SurfaceHomeOwner[] = ["workspace", "project", "track"];

/** What a page can be attached to here. A document takes a cell only. */
const isGivenAPage = (kind: string): kind is SurfaceAnchorHostType =>
  kind !== "document" && isOpenableAnchorKind(kind);

/** How an object's own page picks what draws it, opened by the given button. */
export type PickLook = (button: ReactElement) => ReactNode;

export function CreateItsPage({
  kind,
  id,
  title,
  workspaceId,
  pickLook,
}: {
  kind: string;
  id: string;
  title: string;
  /** The space the object lives in; null: the whole pod's. */
  workspaceId: string | null;
  pickLook?: PickLook;
}) {
  const label = useT(CATALOGS)("create.label");
  const offers = pickLook !== undefined || isGivenAPage(kind);
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: offers && workspaceId !== null,
    staleTime: 60_000,
    retry: false,
  });
  const may = offers && homeWriteAccess(workspaceId, spaces) === "write";
  const makers = trpc.playbooks.listAllPage.useQuery(
    { marketKey: MAKE_A_PAGE, workspaceId, status: "active", limit: 1 },
    { enabled: may && !pickLook, staleTime: 5 * 60_000, retry: false }
  );
  if (may && pickLook) return <>{pickLook(createButton(label))}</>;
  if (!isGivenAPage(kind) || !may || makers.isLoading) return null;
  const maker = makers.data?.playbooks[0]?.id ?? null;
  const of = PICKED.find((k) => k === kind);
  if (of)
    return (
      <WithPicker
        object={{ kind, id }}
        maker={maker}
        scope={{ of, id, name: title, workspaceId }}
      />
    );
  return maker ? <Menu object={{ kind, id }} maker={maker} /> : null;
}

/** The button itself, an element: what opens it adds its own press and ref. */
const createButton = (label: string) => (
  <Button
    isIconOnly
    radius="full"
    variant="light"
    aria-label={label}
    data-create-page=""
    className="pointer-events-auto absolute bottom-3 right-3 h-9 w-auto min-w-9 gap-1.5 bg-background/85 px-2.5 text-foreground/65 ring-1 ring-foreground/10 backdrop-blur-sm"
  >
    <span
      aria-hidden
      className="hidden type-meta group-data-[focus-visible=true]:inline group-data-[hover=true]:inline"
    >
      {label}
    </span>
    <LayoutTemplate aria-hidden className="h-4 w-4 shrink-0" />
  </Button>
);

function WithPicker({
  scope,
  ...menu
}: {
  scope: HomeScope;
  object: HostedAnchor;
  maker: string | null;
}) {
  const control = useHomeControl(scope);
  return (
    <>
      <Menu {...menu} onExisting={control.open} />
      <HomePicker
        scope={scope}
        control={control}
        canPickView={useConsoleRole() === "admin"}
      />
    </>
  );
}

function Menu({
  object,
  maker,
  onExisting,
}: {
  object: HostedAnchor;
  maker: string | null;
  onExisting?: () => void;
}) {
  const t = useT(CATALOGS);
  const router = useRouter();
  const label = t("create.label");
  const make = maker
    ? `/open/playbook/${maker}?${new URLSearchParams({ [SUBJECT_PARAM]: handedValue(object) })}`
    : null;
  return (
    <Dropdown placement="top-end">
      <DropdownTrigger>{createButton(label)}</DropdownTrigger>
      <DropdownMenu
        aria-label={label}
        variant="flat"
        onAction={(key) => {
          if (key === "make" && make) router.push(make);
          if (key === "existing") onExisting?.();
        }}
      >
        {[
          ...(make
            ? [<DropdownItem key="make">{t("create.make")}</DropdownItem>]
            : []),
          ...(onExisting
            ? [
                <DropdownItem key="existing">
                  {t("create.existing")}
                </DropdownItem>,
              ]
            : []),
        ]}
      </DropdownMenu>
    </Dropdown>
  );
}
