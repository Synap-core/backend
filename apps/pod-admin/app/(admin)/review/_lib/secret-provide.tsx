"use client";

/**
 * A SECRET ASKED FOR, as the decision (UX review M3): at most three things
 * before the verb, then the verb beside Refuse.
 *
 *   1. one sentence: "Give **GITHUB_TOKEN** to Claude Code so it can merge on
 *      Synap-core/backend." The secret's name is the current choice, with one
 *      door to change it (the person's vault secrets; ui-composition §12);
 *      no purpose → "The agent did not say what it is for" and Ask what for;
 *   2. how long: This job (up to 60 min) · One read (a new grant), the
 *      session in the vocabulary's word (founder G1);
 *   3. [Give for this job] [Refuse…], then one quiet line: who can read
 *      it for how long, and that it stays on the pod.
 *
 * What the agent declared (For · Used by · On) sits behind "More about this
 * request" (`SecretFacts`, drawn by the story's depth). One of the person's
 * saved secrets, or a NEW one typed here ("Add a new secret": the shared
 * `NewSecretForm`, saved in their vault through `secretsVault.create`, then
 * picked as the one to give; P2 slice 5).
 */

import { useState, type ReactNode } from "react";
import { Button, Select, SelectItem } from "@heroui/react";
import { Check } from "lucide-react";
import { ASK_COPY } from "@synap-core/types/ask";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS, jobNoun } from "../../../_lib/request/copy";
import { InDecisionBar } from "../../../_lib/request/decision-footer";
import { SegmentedChoice } from "../../components/segmented-choice";
import {
  NewSecretForm,
  type CreatedSecret,
} from "../../../_lib/secret/new-secret-field";
import { NEW_SECRET_CATALOGS } from "../../../_lib/secret/copy";
import { SECTION_LABEL, type ProvideControlProps } from "./ask-kit";
import {
  secretCard,
  type SecretCardView,
  type SecretSheet,
} from "./provide-options";

/** A sentence with one bold part, from a catalog line holding `{name}`. */
function withName(sentence: string, mark: string, name: ReactNode): ReactNode {
  const [before, after] = sentence.split(mark);
  return (
    <>
      {before}
      {name}
      {after}
    </>
  );
}

/**
 * Who can read it, for how long — one line, the shared note (`ASK_COPY`), in
 * the vocabulary's noun, as the option above it says (UX review S11).
 */
function secretNote(card: SecretCardView): string {
  const agent = card.usedBy ?? "";
  switch (card.until) {
    case "standing":
      return ASK_COPY.provideStandingGrantNote(agent);
    case "once":
      return ASK_COPY.provideGrantOnceNote(agent, card.minutes);
    case "session":
      return ASK_COPY.provideGrantNote(agent, card.minutes);
    default:
      return ASK_COPY.provideNoGrantNote;
  }
}

export function SecretProvide({
  sheet,
  busy,
  pending,
  onProvide,
  onAskWhatFor,
  askedWhatFor,
  refuse,
}: ProvideControlProps & { sheet: SecretSheet }) {
  const t = useT(REQUEST_CATALOGS);
  const st = useT(NEW_SECRET_CATALOGS);
  const [ref, setRef] = useState(sheet.initialRef ?? "");
  const [changing, setChanging] = useState(!sheet.initialRef);
  const [uses, setUses] = useState(sheet.uses);
  const [adding, setAdding] = useState(false);
  // A secret typed here: picked at once, named until the sheet reads it.
  const [created, setCreated] = useState<CreatedSecret | null>(null);
  const card = secretCard(sheet, ref || null, uses);
  const picked = sheet.choices.find((c) => c.ref === ref) ?? null;
  const pickedName =
    picked?.name ?? (created && created.vaultRef === ref ? created.name : null);
  const has = sheet.choices.length > 0 || created !== null;
  const MARK = "\u0001";
  const name = (
    <>
      <strong className="font-semibold">{pickedName ?? sheet.name}</strong>
      {sheet.choices.length > 0 && (
        <>
          {" · "}
          <button
            type="button"
            data-secret-change=""
            onClick={() => setChanging((c) => !c)}
            aria-expanded={changing}
            className="rq-ink font-medium underline underline-offset-2"
          >
            {t("secret.change")}
          </button>
        </>
      )}
    </>
  );
  const agent = card.usedBy;
  const purpose = card.purpose;
  const sentence = !agent
    ? t("secret.giveNoAgent", { name: MARK })
    : purpose?.action && purpose.on
      ? t("secret.giveToForOn", {
          name: MARK,
          agent,
          action: purpose.action,
          on: purpose.on,
        })
      : purpose?.action
        ? t("secret.giveToFor", { name: MARK, agent, action: purpose.action })
        : t("secret.giveTo", { name: MARK, agent });
  const verb =
    card.until === "once"
      ? t("secret.giveOnce")
      : card.until === "session"
        ? t("secret.giveSession", jobNoun())
        : t("secret.give");

  return (
    <div data-secret-give="" className="flex flex-col gap-4">
      <p className="type-body leading-relaxed text-foreground">
        {withName(sentence, MARK, name)}
      </p>
      {sheet.choices.length > 0 && changing && !adding && (
        <Select
          aria-label={ASK_COPY.providePickSecret}
          placeholder={ASK_COPY.providePickSecret}
          selectedKeys={ref ? [ref] : []}
          onSelectionChange={(keys) => {
            const next = [...(keys as Set<string>)][0] ?? "";
            setRef(next);
            if (next) setChanging(false);
          }}
          isDisabled={busy}
          classNames={{ trigger: "min-h-11" }}
        >
          {sheet.choices.map((c) => (
            <SelectItem key={c.ref} textValue={c.name} description={c.type}>
              {c.name}
            </SelectItem>
          ))}
        </Select>
      )}
      {!purpose && (
        <p
          data-secret-no-purpose=""
          className="flex flex-wrap items-center gap-2 type-caption text-status-stale"
        >
          {ASK_COPY.provideNoPurpose}
          {onAskWhatFor && (
            <Button
              size="sm"
              variant="flat"
              className="min-h-11"
              isDisabled={busy || askedWhatFor}
              onPress={onAskWhatFor}
            >
              {t("secret.askWhatFor")}
            </Button>
          )}
        </p>
      )}
      {!has && !adding && (
        <p data-secret-none="" className="type-caption text-foreground/85">
          {t("secret.none")}
        </p>
      )}
      {adding ? (
        <NewSecretForm
          initialName={sheet.name}
          onCancel={() => setAdding(false)}
          onCreated={(secret) => {
            setCreated(secret);
            setRef(secret.vaultRef);
            setChanging(false);
            setAdding(false);
          }}
        />
      ) : (
        (changing || !has) && (
          <div>
            <Button
              size="sm"
              variant="flat"
              className="min-h-11"
              isDisabled={busy}
              data-secret-add=""
              onPress={() => setAdding(true)}
            >
              {st("new.open")}
            </Button>
          </div>
        )
      )}
      {card.canPickUses && (
        <div className="flex flex-col gap-1.5">
          <span className={SECTION_LABEL}>{t("secret.howLong")}</span>
          <SegmentedChoice
            ariaLabel={t("secret.howLong")}
            active={uses}
            options={[
              {
                key: "session" as const,
                label: t("secret.usesSession", {
                  ...jobNoun(),
                  minutes: secretCard(sheet, ref || null, "session").minutes,
                }),
              },
              { key: "once" as const, label: t("secret.usesOnce") },
            ]}
            onSelect={(k) => setUses(k)}
          />
        </div>
      )}
      <InDecisionBar>
        {has && (
          <Button
            color="primary"
            className="min-h-11 font-semibold"
            startContent={<Check className="h-4 w-4" />}
            isLoading={pending}
            isDisabled={busy || !ref}
            onPress={() =>
              onProvide(
                { kind: "secret", vaultRef: ref },
                {
                  ...(sheet.expectedGranteeId
                    ? { expectedGranteeId: sheet.expectedGranteeId }
                    : {}),
                  ...(card.canPickUses ? { secretUses: uses } : {}),
                }
              )
            }
          >
            {verb}
          </Button>
        )}
        {refuse}
      </InDecisionBar>
      <p
        data-secret-grant-note=""
        className="type-meta leading-relaxed text-foreground/80"
      >
        {secretNote(card)} {t("secret.stays")}
      </p>
    </div>
  );
}

/**
 * Does `SecretFacts` draw anything: did the agent declare a purpose? The ONE
 * test, read by the fold's own (`askHasDepth`).
 */
export function secretHasFacts(
  sheet: SecretSheet | null
): sheet is SecretSheet & { purpose: NonNullable<SecretSheet["purpose"]> } {
  return !!sheet?.purpose;
}

/**
 * What the agent declared (For · Used by · On): the depth of a secret ask,
 * behind "More about this request". Nothing when it declared no purpose.
 */
export function SecretFacts({ sheet }: { sheet: SecretSheet }) {
  const t = useT(REQUEST_CATALOGS);
  if (!secretHasFacts(sheet)) return null;
  const p = sheet.purpose;
  const facts: Array<[string, string]> = [
    [t("secret.for"), p.for],
    [t("secret.usedBy"), p.action ? `${p.tool} (${p.action})` : p.tool],
    ...(p.on ? ([[t("secret.on"), p.on]] as Array<[string, string]>) : []),
  ];
  return (
    <div data-secret-facts="" className="flex flex-col gap-3">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5">
            <dt className="type-meta text-foreground/75">{label}</dt>
            <dd className="break-words type-row-title text-foreground">
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
