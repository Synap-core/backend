"use client";

/**
 * Settings' own menu (decision 7020a986): on an address of Settings the
 * console's side nav, and the phone drawer, are this one. What a person sets
 * up once, theirs first, then the pod's.
 *
 *   ‹ Back to your pod   the console page they came from, else Home
 *   Settings
 *   You · Your pod · …   the groups this viewer is shown (`settingsFor`)
 *
 * Who sees what follows the level they view the console AS, so an owner
 * viewing as an admin has no Ownership row; with no role at all (the pod
 * could not say, a recovery session) it is "You" alone. It reads nothing from
 * the pod: it draws whatever state the pod is in. Its rows are the scope
 * sidebar's (`scope-side-nav.tsx`), in words at every width.
 */
import { Button } from "@heroui/react";
import { SlidersHorizontal } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  activeSettingsPage,
  isSettingsPath,
  settingsFor,
} from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { DrawerSearch, useNavWords } from "../side-nav";
import { useConsoleRole, useViewAs } from "../side-nav-role";
import { SCOPE_NAV_CATALOGS } from "./copy";
import { readCameFrom } from "./settings-came-from";
import {
  BackRow,
  BesideSwitch,
  HEADING,
  NavColumn,
  NavRow,
  NavSheet,
  NavTitle,
  type Size,
} from "./scope-side-nav";

/** The ≥ md column. */
export function SettingsSideNav() {
  const words = useNavWords();
  return (
    <NavColumn label={words.settings}>
      <SettingsNavBody size="column" />
    </NavColumn>
  );
}

/** The < md sheet, opened from the top bar or "All settings". */
export function SettingsNavDrawer({
  isOpen,
  onClose,
  onOpenSearch,
}: {
  isOpen: boolean;
  onClose: () => void;
  onOpenSearch: () => void;
}) {
  const words = useNavWords();
  return (
    <NavSheet label={words.settings} isOpen={isOpen} onClose={onClose}>
      {/* Clear of the sheet's close button. */}
      <div className="pr-10">
        <DrawerSearch onClose={onClose} onOpenSearch={onOpenSearch} />
      </div>
      <SettingsNavBody size="sheet" onNavigate={onClose} />
    </NavSheet>
  );
}

/** The menu itself. Exported for its test (HeroUI's Drawer is a portal). */
export function SettingsNavBody({
  size,
  onNavigate,
}: {
  size: Size;
  onNavigate?: () => void;
}) {
  const t = useT(SCOPE_NAV_CATALOGS);
  const words = useNavWords();
  const groups = settingsFor(useConsoleRole(), useViewAs().viewAs);
  const active = activeSettingsPage(usePathname() ?? "");
  // Known in the browser only: Home until it is read.
  const [back, setBack] = useState("/home");
  useEffect(() => setBack(readCameFrom()), []);
  return (
    <>
      <BackRow
        href={back}
        label={t("settings.back")}
        size={size}
        onNavigate={onNavigate}
      />
      <NavTitle>{words.settings}</NavTitle>
      {groups.map((group) => (
        <div key={group.id}>
          <p className={HEADING}>{words.settingsGroup(group)}</p>
          <ul className="flex flex-col gap-px">
            {group.pages.map((page) => (
              <li key={page.id}>
                <NavRow
                  href={page.href}
                  label={words.settingsPage(page)}
                  active={page.id === active}
                  size={size}
                  onNavigate={onNavigate}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="mt-auto pt-3">
        <BesideSwitch size={size} />
      </div>
    </>
  );
}

/** Phone only, over a page of Settings: the quiet door to its menu. */
export function AllSettingsButton({ onOpen }: { onOpen: () => void }) {
  const t = useT(SCOPE_NAV_CATALOGS);
  if (!isSettingsPath(usePathname() ?? "")) return null;
  return (
    <div className="px-2 pt-2 md:hidden">
      <Button
        variant="light"
        radius="md"
        onPress={onOpen}
        className="min-h-11 px-2 text-foreground/65"
        startContent={<SlidersHorizontal className="h-4 w-4" aria-hidden />}
      >
        {t("settings.all")}
      </Button>
    </div>
  );
}
