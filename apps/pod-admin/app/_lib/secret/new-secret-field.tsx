"use client";

/**
 * A NEW secret, typed by the person (P2 slice 5): the ONE masked field and the
 * ONE web door that saves it in their vault (`secretsVault.create`, a human-only
 * door: an agent key never reaches it, `routers/secrets-vault.ts`).
 *
 *   `NewSecretInput` — the masked field alone (never echoed, never autofilled
 *     from a saved login). An install's setup (`SetupHandOver`) hands its value
 *     to `proposals.repair`, which saves it in the vault itself.
 *   `NewSecretForm` — a name and the masked field, saved at once through
 *     `secretsVault.create`; the host gets the new secret's `vault://` ref.
 *     Drawn by Accounts → Secrets and by Review's secret ask (which, until
 *     this field, could only hand over a secret already saved).
 *
 * The value never leaves this component except in the one create call; the
 * pod answers metadata and the ref, never the value.
 */

import { useEffect, useRef, useState } from "react";
import { Button, Input } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useT } from "../../../lib/i18n/locale-provider";
import { NEW_SECRET_CATALOGS } from "./copy";

/** The masked field: what a person types a key or password into. */
export function NewSecretInput({
  label,
  value,
  onValueChange,
  isDisabled = false,
  placeholder,
  description,
  autoFocus = false,
  visibleLabel = false,
  keepFromManagers = false,
}: {
  /** Its accessible name: the setting or secret it fills. */
  label: string;
  /**
   * Draw `label` as the field's own visible label (tied to the input), for a
   * form that shows one; otherwise it is the accessible name only.
   */
  visibleLabel?: boolean;
  value: string;
  onValueChange: (value: string) => void;
  isDisabled?: boolean;
  placeholder?: string;
  description?: string;
  autoFocus?: boolean;
  /**
   * The key is for one use and is never saved: ask password managers (1Password,
   * LastPass, Bitwarden) not to fill it or offer to save it.
   */
  keepFromManagers?: boolean;
}) {
  return (
    <Input
      type="password"
      autoComplete="new-password"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck="false"
      {...(keepFromManagers
        ? {
            "data-1p-ignore": "true",
            "data-lpignore": "true",
            "data-bwignore": "true",
            "data-form-type": "other",
          }
        : {})}
      {...(visibleLabel ? { label } : { "aria-label": label })}
      placeholder={placeholder}
      description={description}
      value={value}
      onValueChange={onValueChange}
      isDisabled={isDisabled}
      autoFocus={autoFocus}
      data-new-secret-value=""
      classNames={{ inputWrapper: "min-h-11" }}
    />
  );
}

/** What `secretsVault.create` is sent, or null while something is missing. */
export function newSecretCall(
  name: string,
  value: string
): { name: string; type: "api_key"; value: string } | null {
  const n = name.trim();
  if (!n || !value) return null;
  return { name: n.slice(0, 255), type: "api_key", value };
}

export interface CreatedSecret {
  id: string;
  name: string;
  /** `vault://<id>`: what an ask or a setup takes. */
  vaultRef: string;
}

/**
 * A name and the masked field, saved in the person's vault. `initialName`:
 * the name the asker used (an ask's `GITHUB_TOKEN`), editable.
 */
export function NewSecretForm({
  initialName = "",
  onCreated,
  onCancel,
  autoFocusName = false,
}: {
  initialName?: string;
  /** Focus the name on mount: the form replaced the control that opened it. */
  autoFocusName?: boolean;
  onCreated: (secret: CreatedSecret) => void;
  /** Drawn as Cancel when the host can fold the form away. */
  onCancel?: () => void;
}) {
  const t = useT(NEW_SECRET_CATALOGS);
  const utils = trpc.useUtils();
  const [name, setName] = useState(initialName);
  // Opened by a control that is gone now ("Add a new secret"): focus starts
  // on the name, never on the page body. Done here, not by the field's
  // `autoFocus`, which react-aria defers.
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocusName) nameInput.current?.focus();
  }, [autoFocusName]);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = trpc.secretsVault.create.useMutation({
    onSuccess: (made) => {
      setValue("");
      void utils.secretsVault.invalidate();
      onCreated({ id: made.id, name: made.name, vaultRef: made.vaultRef });
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      // The catalog's words, never the pod's English (i18n.md §8): the one
      // refusal a person can meet here is a failed save.
      setError(t("new.failed"));
    },
  });
  const call = newSecretCall(name, value);
  const busy = create.isPending;

  return (
    <form
      data-new-secret=""
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!call || busy) return;
        setError(null);
        create.mutate(call);
      }}
    >
      <Input
        label={t("new.name")}
        labelPlacement="outside"
        placeholder={t("new.namePlaceholder")}
        value={name}
        onValueChange={setName}
        isDisabled={busy}
        ref={nameInput}
        data-new-secret-name=""
        classNames={{ inputWrapper: "min-h-11" }}
      />
      <NewSecretInput
        label={t("new.value")}
        visibleLabel
        value={value}
        onValueChange={setValue}
        isDisabled={busy}
        description={t("new.valueHint")}
      />
      {error && (
        <p role="alert" className="type-meta text-status-down">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          color="primary"
          className="min-h-11"
          isLoading={busy}
          isDisabled={!call || busy}
          data-new-secret-save=""
        >
          {t("new.save")}
        </Button>
        {onCancel && (
          <Button
            variant="light"
            className="min-h-11"
            isDisabled={busy}
            onPress={onCancel}
          >
            {t("new.cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}
