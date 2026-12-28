"use client";

/**
 * The ONE preset row (founder, 19 Dec 2026: "one way for all agents, base
 * defaults, override by exception"), as the two shapes a screen draws it:
 *  - `PresetRadio`: one choice as a radio, each with its line (the access
 *    chooser's role list, an app's consent, an access request's "Allow
 *    less");
 *  - `PresetChip`: one chip per row, its choices in a menu (each agent row
 *    of a device approval).
 * The screen passes only the presets it can store (`agent-access-model`);
 * no radio on when what is set is no preset (it was set by hand), and the
 * row says so. Words come from the caller's catalog: this file draws.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Radio,
  RadioGroup,
} from "@heroui/react";
import { ChevronDown } from "lucide-react";
import {
  AGENT_ACCESS_PRESETS,
  DEFAULT_AGENT_ACCESS_PRESET,
  type AgentAccessPresetId,
} from "@synap-core/types/grants";
import { useT } from "../../../lib/i18n/locale-provider";
import { andList } from "./access-view";
import { ACCESS_CATALOGS } from "./copy";
import { AGENT_ACCESS_CATALOGS } from "./agent-access-copy";

/** One preset as a screen offers it. */
export interface PresetOption {
  readonly id: string;
  readonly name: string;
  /** What it gives, in one line (the radio; the chip omits it). */
  readonly line?: string;
  /** The declared default, marked once. */
  readonly recommended?: string;
}

export function PresetRadio({
  label,
  options,
  value,
  onChange,
  isDisabled,
  customNote,
  testId = "chooser-presets",
}: {
  label: string;
  options: readonly PresetOption[];
  /** The preset on, or null when what is set is none of them. */
  value: string | null;
  onChange: (id: string) => void;
  isDisabled?: boolean;
  /** Said under the radio when no preset is on. */
  customNote?: string;
  testId?: string;
}) {
  return (
    <RadioGroup
      label={label}
      size="sm"
      value={value ?? ""}
      isDisabled={isDisabled}
      onValueChange={(v) => {
        const next = options.find((o) => o.id === v);
        if (next) onChange(next.id);
      }}
      description={value === null ? customNote : undefined}
      data-testid={testId}
    >
      {options.map((o) => (
        <Radio
          key={o.id}
          value={o.id}
          description={o.line}
          classNames={{ base: "min-h-11" }}
        >
          {o.name}
          {o.recommended ? (
            <span className="ml-1.5 text-tiny text-foreground/65">
              {o.recommended}
            </span>
          ) : null}
        </Radio>
      ))}
    </RadioGroup>
  );
}

export function PresetChip({
  label,
  menuLabel,
  options,
  value,
  customLabel,
  onChange,
  isDisabled,
  testId = "preset-chip",
}: {
  /** What the chip sets ("Access"), said before its value. */
  label: string;
  /** The menu's name for a screen reader ("Access for Codex"). */
  menuLabel: string;
  options: readonly PresetOption[];
  value: string | null;
  /** The chip's words when no preset is on (set by hand). */
  customLabel: string;
  onChange: (id: string) => void;
  isDisabled?: boolean;
  testId?: string;
}) {
  const on = options.find((o) => o.id === value);
  return (
    <div className="flex items-center gap-2" data-testid={testId}>
      <span className="text-small text-foreground/65">{label}</span>
      <Dropdown>
        <DropdownTrigger>
          <Button
            size="sm"
            radius="md"
            variant="flat"
            isDisabled={isDisabled}
            endContent={<ChevronDown aria-hidden className="h-3.5 w-3.5" />}
          >
            {on ? on.name : customLabel}
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={menuLabel}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={on ? new Set([on.id]) : new Set<string>()}
          onAction={(key) => onChange(String(key))}
          items={options.map((o) => ({ ...o }))}
        >
          {(o) => (
            <DropdownItem key={o.id} description={o.recommended}>
              {o.name}
            </DropdownItem>
          )}
        </DropdownMenu>
      </Dropdown>
    </div>
  );
}

/**
 * The presets an AI starts on, in one line, from the ONE list
 * (`AGENT_ACCESS_PRESETS`): the New key page's agent card says what an
 * agent will start on and what else it may be given, never a list of its
 * own.
 */
export function AgentPresetsLine() {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const name = (id: AgentAccessPresetId) => t(`chooser.preset.${id}.name`);
  const others = AGENT_ACCESS_PRESETS.filter(
    (p) => p.id !== DEFAULT_AGENT_ACCESS_PRESET
  ).map((p) => name(p.id));
  return (
    <span
      className="type-meta text-foreground/65"
      data-testid="agent-presets-line"
    >
      {t("keyCard.presets", {
        normal: name(DEFAULT_AGENT_ACCESS_PRESET),
        others: andList(ta, others),
      })}
    </span>
  );
}
