"use client";

/**
 * `/intelligence/services/[id]` — one registered AI service
 * (`intelligence_services`): its health and last check (Check now,
 * `capabilities.checkHealth`), version, how it was chosen when it answers,
 * Make default (`intelligenceRegistry.setDefault`), Turn off / on
 * (`intelligenceRegistry.update`, a sensitive action: proof of presence) and
 * Unregister (`intelligenceRegistry.unregister`).
 *
 * Whether it answers is the resolver's verdict (`intelligenceRegistry.list`
 * `isDefault`); its row (`.get`) carries the stored flag and the health
 * columns. Not offered here: rotating its key (`rotateKey` needs the new key
 * typed in, a form of its own; not asked for in this wave).
 */

import { addToast, Button } from "@heroui/react";
import { RefreshCw, Star } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { intelligenceHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { formatRelative, readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import { useUpdateIntelligenceService } from "../../../_lib/presence/use-sensitive-actions";
import { loadFailure, notFound } from "../../../_lib/object/load-failure";
import { consoleFrame } from "../../../_lib/object/views/object-frame";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  howChosen,
  serviceHealthPill,
  serviceStatePill,
} from "./intelligence-model";
import { useCheckNow } from "./service-tab";

const KIND = "intelligence_service";
const NOUN = resolveObjectNoun(KIND);
const FRAME = consoleFrame({
  get label() {
    return navWord("intelligence");
  },
  href: intelligenceHref("service"),
});

export function ServicePage({ id }: { id: string }) {
  const router = useRouter();
  const utils = trpc.useUtils();
  const service = trpc.intelligenceRegistry.get.useQuery(
    { id },
    { staleTime: 30_000 }
  );
  const list = trpc.intelligenceRegistry.list.useQuery(undefined, {
    staleTime: 30_000,
  });
  const refresh = () => {
    void utils.intelligenceRegistry.list.invalidate();
    void utils.intelligenceRegistry.get.invalidate({ id });
  };
  const fail =
    (what: string) =>
    (e: { message: string; data?: { code?: string | null } | null }) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: `Couldn't ${what}`,
        description: readableError(e.message),
        color: "danger",
      });
    };
  const check = useCheckNow(refresh);
  const makeDefault = trpc.intelligenceRegistry.setDefault.useMutation({
    onSuccess: () => {
      refresh();
      addToast({ title: "It is now the pod's default", color: "default" });
    },
    onError: fail("make it the default"),
  });
  const update = useUpdateIntelligenceService({
    onSuccess: refresh,
    onError: fail("change the service"),
  });
  const unregister = trpc.intelligenceRegistry.unregister.useMutation({
    onSuccess: () => {
      void utils.intelligenceRegistry.list.invalidate();
      addToast({ title: "Service unregistered", color: "default" });
      router.replace(intelligenceHref("service"));
    },
    onError: fail("unregister the service"),
  });

  useEffect(() => {
    if (service.isError) redirectToLoginIfUnauthorized(service.error);
  }, [service.isError, service.error]);

  if (service.isLoading) return FRAME.loading(NOUN);
  if (service.isError || !service.data)
    return FRAME.failure({
      kind: KIND,
      id,
      failure: loadFailure(service.error, NOUN) ?? notFound(NOUN),
    });

  const s = service.data;
  // Named apart: `exit-door` reads "Pending: <name>." as a tooltip naming a missing procedure.
  const updating = update.isPending;
  const unregistering = unregister.isPending;
  const answers = list.data?.find((r) => r.id === s.id)?.isDefault;
  const health = serviceHealthPill(s.lastHealthStatus);
  const state = serviceStatePill(s);

  return FRAME.object({
    header: {
      kind: KIND,
      title: s.name,
      summary:
        answers === undefined
          ? list.isError
            ? "Couldn't read whether it is the one that answers."
            : undefined
          : answers
            ? `It answers every AI turn of a space with no service of its own. ${howChosen(s.isDefault)}.`
            : "Registered, but another service answers.",
      status: s.enabled && s.status === "active" ? health : state,
      breadcrumb: FRAME.breadcrumb?.(s.name),
      primaryAction: (
        <Button
          size="sm"
          color="primary"
          radius="md"
          isLoading={check.isPending}
          startContent={
            check.isPending ? null : <RefreshCw className="h-3.5 w-3.5" />
          }
          onPress={() => check.mutate({ serviceId: s.serviceId })}
        >
          Check now
        </Button>
      ),
      secondaryActions: !s.enabled ? (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          isLoading={update.isPending}
          onPress={() => update.mutate({ id: s.id, enabled: true })}
        >
          Turn on
        </Button>
      ) : answers === false ? (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          isLoading={makeDefault.isPending}
          startContent={
            makeDefault.isPending ? null : <Star className="h-3.5 w-3.5" />
          }
          onPress={() => makeDefault.mutate({ serviceId: s.serviceId })}
        >
          Make default
        </Button>
      ) : undefined,
    },
    facts: [
      { label: "State", value: state.label },
      { label: "Version", value: s.version || "Not reported" },
      {
        label: "Last check",
        value: s.lastHealthCheck ? formatRelative(s.lastHealthCheck) : "Never",
      },
      { label: "Address", value: s.webhookUrl, mono: true },
    ],
    factColumns: 4,
    advanced: {
      ids: [
        { label: "Service ID", value: s.serviceId },
        { label: "Row ID", value: s.id },
      ],
    },
    danger: [
      ...(s.enabled
        ? [
            {
              key: "disable",
              label: "Turn this service off",
              description:
                "No AI turn is sent to it until you turn it on again.",
              consequence: (
                <p className="text-[12.5px] text-foreground/75">
                  {answers
                    ? `${s.name} answers now: once it is off, the pod moves to the next working service, or to the address it was installed with.`
                    : `${s.name} stops receiving AI turns from any space pinned to it.`}
                </p>
              ),
              confirmLabel: "Turn off",
              confirmColor: "warning" as const,
              isPending: updating,
              onConfirm: () => update.mutateAsync({ id: s.id, enabled: false }),
            },
          ]
        : []),
      {
        key: "unregister",
        label: "Unregister this service",
        description:
          "Removes it from this pod. Registering it again needs its key.",
        consequence: (
          <p className="text-[12.5px] text-foreground/75">
            {s.name} is removed from this pod with its stored key.
            {answers
              ? " It answers now: the pod moves to the next working service, or to the address it was installed with."
              : ""}
          </p>
        ),
        confirmLabel: "Unregister",
        isPending: unregistering,
        onConfirm: () => unregister.mutateAsync({ id: s.id }),
      },
    ],
  });
}
