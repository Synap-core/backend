/**
 * /make: say what a cell should do, see it, keep it on the pod.
 *
 *   ?wish=      what was typed elsewhere (the command bar): it fills the field
 *               and nothing more. An address never makes or saves anything.
 *   ?cell=      the key of a cell already kept: a change is the same page.
 *   ?from=computer  one the desktop app holds, to be made a cell of the pod.
 *
 * Any signed-in person may open it; the pod checks each act again (only an
 * owner or admin of a space keeps a cell in it).
 */
import type { Metadata } from "next";
import { headers } from "next/headers";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { podAdminRole } from "../../lib/kratos";
import { opensHome } from "../../lib/route-policy";
import { CommandBarRole } from "../_lib/command-bar/command-bar";
import { ReceiverIdentityProvider } from "../_lib/receiver-shell";
import { MakeCell } from "./make-cell";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: resolveObjectNoun("cell") };

const text = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : null;

export default async function MakePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { wish, cell, from } = await searchParams;
  const h = await headers();
  const role = await podAdminRole(h);
  return (
    <ReceiverIdentityProvider
      podHost={h.get("host") ?? undefined}
      identity={h.get("x-pod-admin-email") ?? undefined}
      canGoHome={opensHome(role)}
    >
      <CommandBarRole role={role === "admin" ? "admin" : "member"} />
      <MakeCell
        key={text(cell) ?? ""}
        wish={text(wish) ?? ""}
        cellKey={text(cell)}
        fromComputer={text(from) === "computer"}
      />
    </ReceiverIdentityProvider>
  );
}
