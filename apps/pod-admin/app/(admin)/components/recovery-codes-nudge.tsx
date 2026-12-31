"use client";

/**
 * The quiet pointer to "Keep your access" — what the Safety page shows while
 * the ways-in rule says the person is short (the ONE rule, `securityNudge`,
 * `_lib/presence/ways-in/ways-in-model.ts`). It is one line and one link: not
 * a warning, not a card, no skip. On Home the same ask is a step of the "Get
 * set up" card, then the top bar's mark. Admins go to the last
 * chapter (`/start/access`), members to their Security page
 * (`keepAccessHref`). The question itself is asked only there.
 *
 *   - `SecurityNudge` — the line.
 *   - `useSecurityNudge` — what the rule asks for right now; the top bar's
 *     mark reads it too.
 *   - `useRecoveryCodesState` — the recovery codes' cached status.
 *
 * One nudge at a time, the journey first: while the secure-access step (or
 * the first question) is due, setup speaks and this line waits
 * (`nudgeMarks`). A failed read shows nothing here: this is a pointer, not
 * the door; the door shows the failure with a Retry.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { recoveryApi } from "../../../lib/account-recovery";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "../../_lib/presence/ways-in/copy";
import { useWaysIn } from "../../_lib/presence/ways-in/use-ways-in";
import { useThisDevicePasskey } from "../../_lib/presence/device-link/use-this-device";
import {
  nudgeMarks,
  securityNudge,
  type RecoveryCodesState,
  type SecurityNudge as SecurityNudgeKind,
} from "../../_lib/presence/ways-in/ways-in-model";
import { keepAccessHref } from "../../_lib/keep-access/keep-access-model";
import { useDueSetupStep } from "./use-due-setup-step";
import { useConsoleRole } from "./side-nav-role";

export type { RecoveryCodesState } from "../../_lib/presence/ways-in/ways-in-model";

const CATALOGS = { en, fr };

/**
 * The shared status read behind the card and the top bar's mark.
 *
 * One read per page load — but a SUCCESSFUL read only: a failed read
 * ("unknown") is never cached, so the next mount tries again. And creating
 * codes (`/settings/security`) calls {@link invalidateRecoveryCodesState}, so
 * the ⚠ does not outlive the codes on client navigation. Mounted hooks are
 * told to re-read.
 */
export function createRecoveryCodesStateCache(
  readStatus: () => Promise<{
    ok: boolean;
    data?: { recoveryCodes: { set: boolean } };
  }>
) {
  let pending: Promise<RecoveryCodesState> | null = null;
  const listeners = new Set<() => void>();
  return {
    read(): Promise<RecoveryCodesState> {
      if (pending) return pending;
      const p: Promise<RecoveryCodesState> = readStatus()
        .then((r) =>
          r.ok && r.data
            ? r.data.recoveryCodes.set
              ? "set"
              : "not_set"
            : "unknown"
        )
        .catch(() => "unknown" as const)
        .then((state) => {
          if (state === "unknown" && pending === p) pending = null;
          return state;
        });
      pending = p;
      return p;
    },
    invalidate(): void {
      pending = null;
      for (const l of listeners) l();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const cache = createRecoveryCodesStateCache(() => recoveryApi.status());

/** Call after codes were created (or replaced): the next read goes to the pod. */
export const invalidateRecoveryCodesState = (): void => cache.invalidate();

export function useRecoveryCodesState(): RecoveryCodesState {
  const [state, setState] = useState<RecoveryCodesState>("unknown");
  useEffect(() => {
    let live = true;
    const load = () => void cache.read().then((s) => live && setState(s));
    load();
    const off = cache.subscribe(load);
    return () => {
      live = false;
      off();
    };
  }, []);
  return state;
}

/** What the top bar's ⚠ and Home's card ask for right now, or null. */
export function useSecurityNudge(): SecurityNudgeKind {
  const codes = useRecoveryCodesState();
  const { state } = useWaysIn();
  const thisDevice = useThisDevicePasskey();
  return securityNudge(state, codes, thisDevice);
}

export function SecurityNudge() {
  const t = useT(CATALOGS);
  const role = useConsoleRole();
  const asked = useSecurityNudge();
  const setup = useDueSetupStep();
  if (!nudgeMarks(asked, setup?.step ?? null)) return null;
  return (
    <p className="mb-5 type-caption text-foreground/65">
      {t("nudge.line")}{" "}
      <Link
        href={keepAccessHref(role)}
        className="rounded-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        {t("nudge.open")}
      </Link>
    </p>
  );
}
