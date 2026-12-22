"use client";

/**
 * The two described choices Know-how's forms share: a rule's strength and a
 * skill's delivery. Each option says what it does in one line, the same
 * radio shape as `WriteModeChoice`.
 */

import { Radio, RadioGroup } from "@heroui/react";
import type { RuleStrength } from "@synap-core/types/skill-rule";
import { useT } from "../../../../lib/i18n/locale-provider";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";

function DescribedChoice<K extends string>({
  label,
  value,
  onChange,
  options,
  autoFocus,
}: {
  label: string;
  value: K;
  onChange: (value: K) => void;
  options: ReadonlyArray<{
    key: K;
    label: string;
    line: string;
    disabled?: boolean;
  }>;
  autoFocus?: boolean;
}) {
  return (
    <RadioGroup
      label={label}
      size="sm"
      classNames={{ label: "text-[12.5px] text-foreground" }}
      value={value}
      onValueChange={(v) => onChange(v as K)}
    >
      {options.map((o) => (
        <Radio
          key={o.key}
          value={o.key}
          description={o.line}
          isDisabled={o.disabled}
          autoFocus={autoFocus && o.key === value}
        >
          {o.label}
        </Radio>
      ))}
    </RadioGroup>
  );
}

export function StrengthChoice({
  value,
  onChange,
  autoFocus,
}: {
  value: RuleStrength;
  onChange: (value: RuleStrength) => void;
  autoFocus?: boolean;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  return (
    <DescribedChoice
      label={t("fact.strength")}
      value={value}
      onChange={onChange}
      autoFocus={autoFocus}
      options={[
        {
          key: "guidance",
          label: t("strength.guidance"),
          line: t("strength.guidance.line"),
        },
        {
          key: "must",
          label: t("strength.must"),
          line: t("strength.must.line"),
        },
      ]}
    />
  );
}

export function DeliveryChoice({
  everyTurn,
  onChange,
  tooLong,
  autoFocus,
}: {
  everyTurn: boolean;
  onChange: (everyTurn: boolean) => void;
  /** Too long to ever be sent every turn: that choice says so and is off. */
  tooLong: boolean;
  autoFocus?: boolean;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  return (
    <DescribedChoice
      label={t("fact.reaches")}
      value={everyTurn && !tooLong ? "every" : "fits"}
      onChange={(v) => onChange(v === "every")}
      autoFocus={autoFocus}
      options={[
        { key: "fits", label: t("reach.fits"), line: t("reach.fits.line") },
        {
          key: "every",
          label: t("reach.always"),
          line: tooLong ? t("reach.tooLong.line") : t("reach.always.line"),
          disabled: tooLong,
        },
      ]}
    />
  );
}
