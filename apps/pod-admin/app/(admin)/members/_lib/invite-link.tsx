"use client";

/**
 * One invitation link, always readable: the whole link, selected by one tap,
 * with a Copy button beside it. Shown wherever a link was just made, so the
 * person has it even when the browser refuses the clipboard (iOS does, outside
 * the tap itself).
 */

import { CopyButton } from "../../../_lib/copy-button";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function inviteUrl(token: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/invite/${token}`;
}

export function InviteLink({ url }: { url: string }) {
  const t = useT(CATALOGS);
  return (
    <div className="flex items-center gap-2 rounded-md bg-foreground/[0.04] px-3 py-2 ring-1 ring-inset ring-foreground/10">
      <span className="min-w-0 flex-1 select-all break-all font-mono type-label text-foreground/65">
        {url}
      </span>
      <CopyButton
        text={url}
        label={t("link.copy")}
        copiedLabel={t("link.copied")}
      />
    </div>
  );
}

/** A new link the clipboard refused, with what became of the earlier one. */
export function NewInviteLink({ url, note }: { url: string; note: string }) {
  return (
    <div role="status" className="flex flex-col gap-1.5 px-3 pb-3">
      <p className="type-meta text-foreground/80">{note}</p>
      <InviteLink url={url} />
    </div>
  );
}
