"use client";

/**
 * Display › Renderers › Local pack: connect THIS browser to a renderer pack
 * served on this computer (the renderer dev server, decision d983fb6d), and
 * choose what it draws: everything, or the content types it declares. One
 * state at a time:
 *
 *   not connected   ONE quiet row, "Local pack · Connect…": developer
 *                   setup, never at rest (rule ui-composition §0.4) and
 *                   never filled (the page's one filled button is Synap's
 *                   Update). Connect… opens the address (default
 *                   `LOCAL_PACK_DEFAULT_URL`) and its Connect on demand
 *   connected       where it stands (the banner's words), Use for
 *                   (Everything / These types: the pack's types in the
 *                   groups of "Who draws what", Documents · Views ·
 *                   Records · Engine pages · Console, each heading toggling its
 *                   group), the
 *                   documents switch when it draws documents, Stop
 *
 * Nothing here is written to the pod: the choices live in this browser
 * (`local-pack-store.ts`). Pod admins only (the provider holds nothing for
 * anyone else, so this card draws nothing). Its own file beside
 * `renderers-card.tsx`; the page places it.
 */

import { useId, useState } from "react";
import {
  Button,
  Checkbox,
  CheckboxGroup,
  Chip,
  Input,
  Radio,
  RadioGroup,
  Switch,
} from "@heroui/react";
import {
  LOCAL_PACK_DEFAULT_URL,
  localPackAddress,
} from "@synap-core/types/renderables";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { SectionCard } from "../../../components/section-card";
import {
  en,
  fr,
  contentTypeKey,
} from "../../../../_lib/object/content/local-pack/copy";
import {
  bannerState,
  choosableTypes,
  drawnRead,
  groupContentTypes,
  packWrites,
  toggleGroup,
  type ContentTypeGroup,
} from "../../../../_lib/object/content/local-pack/local-pack-model";
import { useLocalPack } from "../../../../_lib/object/content/local-pack/local-pack-provider";

const CATALOGS = { en, fr };

const GROUP_KEYS = {
  documents: "localPack.group.documents",
  views: "localPack.group.views",
  records: "localPack.group.records",
  engine: "localPack.group.engine",
  console: "localPack.group.console",
} as const satisfies Record<ContentTypeGroup, keyof typeof en>;

export function LocalPackCard() {
  const pack = useLocalPack();
  const t = useT(CATALOGS);
  const [address, setAddress] = useState(LOCAL_PACK_DEFAULT_URL);
  const [touched, setTouched] = useState(false);
  // Not connected: the address opens on demand, never at rest.
  const [open, setOpen] = useState(false);
  const formId = useId();
  if (!pack.available) return null;
  const typeLabel = (type: string) => {
    const k = contentTypeKey(type);
    return k.key === "localPack.type.view"
      ? t(k.key, { name: k.name })
      : t(k.key);
  };

  if (!pack.settings) {
    const valid = localPackAddress(address).ok;
    return (
      <div className="flex flex-col gap-2 px-1" data-local-pack-state="off">
        <div className="flex items-center justify-between gap-2 text-small text-foreground/65">
          <span>{t("localPack.title")}</span>
          <Button
            size="sm"
            variant="light"
            aria-expanded={open}
            aria-controls={open ? formId : undefined}
            onPress={() => setOpen((o) => !o)}
          >
            {t("localPack.connectMore")}
          </Button>
        </div>
        {open ? (
          <form
            id={formId}
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setTouched(true);
              if (valid) pack.connect(address);
            }}
          >
            <p className="text-small text-foreground/65">
              {t("localPack.hint")}
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Input
                size="sm"
                className="max-w-sm"
                label={t("localPack.address")}
                value={address}
                onValueChange={setAddress}
                isInvalid={touched && !valid}
                errorMessage={t("localPack.address.invalid")}
              />
              {/* Developer setup: never the page's filled button. */}
              <Button type="submit" size="sm" variant="flat">
                {t("localPack.connect")}
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    );
  }

  const read = drawnRead(pack.connection);
  const types = choosableTypes(read);
  const use = pack.settings.use;
  const state = bannerState(pack.connection, pack.tab, pack.settings);
  return (
    <SectionCard
      title={t("localPack.title")}
      hint={pack.settings.url}
      actions={
        <>
          <Chip size="sm" variant="flat">
            {t("localPack.onlyHere")}
          </Chip>
          <Button size="sm" variant="light" onPress={pack.stop}>
            {t("localPack.stop")}
          </Button>
        </>
      }
    >
      <div
        className="flex flex-col gap-3"
        data-local-pack-state={state ?? "off"}
      >
        {state === "not-answering" ? (
          <div className="flex items-center gap-2 text-small text-danger">
            <span>
              {t("localPack.banner.notAnswering", {
                address: pack.settings.url,
              })}{" "}
              {t("localPack.banner.blocked")}
            </span>
            <Button size="sm" variant="light" onPress={pack.retry}>
              {t("localPack.retry")}
            </Button>
          </div>
        ) : null}
        {types.length > 0 ? (
          <RadioGroup
            label={t("localPack.use")}
            // The card's text size (HeroUI's `sm` = `text-small`, as the
            // Switch below), never the larger default.
            size="sm"
            classNames={{ label: "text-small" }}
            orientation="horizontal"
            value={use.mode}
            onValueChange={(mode) =>
              pack.setUse(
                mode === "types"
                  ? {
                      mode: "types",
                      types: use.mode === "types" ? use.types : [],
                    }
                  : { mode: "everything" }
              )
            }
          >
            <Radio value="everything">{t("localPack.use.everything")}</Radio>
            <Radio value="types">{t("localPack.use.types")}</Radio>
          </RadioGroup>
        ) : null}
        {use.mode === "types" && types.length > 0 ? (
          <div className="flex flex-col gap-3">
            {/* The groups of "Who draws what": each heading toggles its group. */}
            {groupContentTypes(types).map(({ group, types: inGroup }) => {
              const chosen = inGroup.filter((x) => use.types.includes(x));
              return (
                <div key={group} className="flex flex-col gap-1">
                  <Checkbox
                    size="sm"
                    isSelected={chosen.length === inGroup.length}
                    isIndeterminate={
                      chosen.length > 0 && chosen.length < inGroup.length
                    }
                    onValueChange={(on) =>
                      pack.setUse({
                        mode: "types",
                        types: toggleGroup(use.types, inGroup, on, types),
                      })
                    }
                  >
                    <span className="font-medium">{t(GROUP_KEYS[group])}</span>
                  </Checkbox>
                  {inGroup.length > 1 ? (
                    <CheckboxGroup
                      size="sm"
                      aria-label={t(GROUP_KEYS[group])}
                      className="ps-6"
                      orientation="horizontal"
                      value={chosen}
                      onValueChange={(next) =>
                        pack.setUse({
                          mode: "types",
                          types: toggleGroup(
                            toggleGroup(use.types, inGroup, false, types),
                            next,
                            true,
                            types
                          ),
                        })
                      }
                    >
                      {inGroup.map((type) => (
                        <Checkbox key={type} value={type}>
                          {typeLabel(type)}
                        </Checkbox>
                      ))}
                    </CheckboxGroup>
                  ) : null}
                </div>
              );
            })}
            {use.types.length === 0 ? (
              <p className="text-small text-danger">
                {t("localPack.use.none")}
              </p>
            ) : null}
          </div>
        ) : null}
        {packWrites(read) ? (
          <Switch
            size="sm"
            isSelected={pack.tab?.writes ?? false}
            onValueChange={pack.setWrites}
          >
            <span className="flex flex-col">
              <span>{t("localPack.writes")}</span>
              <span className="text-tiny text-foreground-500">
                {t("localPack.writes.hint")}
              </span>
            </span>
          </Switch>
        ) : null}
      </div>
    </SectionCard>
  );
}
