"use client";

/**
 * `/devices/[id]` — one computer in the console (pod admin, any member's),
 * keyed by its user id. The row comes from `machines.adminList` (there is no
 * single-computer read; the list is the same cache the Devices page holds).
 * The body is `ComputerObject`, the same page `/my-devices/[id]` draws for
 * the owner;
 * this route adds the admin's links out (the agent, the key, the owner) and
 * "What it can do": each key's access, with the door to change it.
 */

import { useParams } from "next/navigation";
import { trpc } from "../../../../lib/trpc";
import { agentHref, navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { useReauthOnUnauthorized } from "../../../_lib/object/use-reauth";
import { consoleFrame } from "../../../_lib/object/views/object-frame";
import { ComputerObject, type ComputerLinks } from "../_lib/computer-object";
import { usePodKeyDefaults } from "../_lib/pod-key-lifetime";
import { computersRefetchMs } from "../_lib/computer-model";

const FRAME = consoleFrame({
  get label() {
    return navWord("computers");
  },
  href: navHref("computers"),
});

const LINKS: ComputerLinks = {
  agentHref,
  keyHref: (keyId) => navHref("keys", { focus: keyId }),
  ownerHref: (userId) => navHref("members", { focus: userId }),
};

export default function ComputerPage() {
  const { id } = useParams<{ id: string }>();
  const list = trpc.machines.adminList.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
    // Read again only while an agent added here waits on its computer.
    refetchInterval: (q) => computersRefetchMs(q.state.data),
  });
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const defaults = usePodKeyDefaults();
  useReauthOnUnauthorized(list.error);

  return (
    <ComputerObject
      id={id}
      computer={
        list.data ? (list.data.find((c) => c.id === id) ?? null) : undefined
      }
      isLoading={list.isLoading}
      error={list.error}
      frame={FRAME}
      viewerId={me.data?.id ?? null}
      links={LINKS}
      podDefaultDays={
        defaults.read.state === "ok" ? defaults.read.value.keyTtlDays : null
      }
      accessView="keys"
    />
  );
}
