"use client";

/**
 * Service (a tab of `/intelligence`): the AI service that answers every AI
 * turn of a space with no pin, as the pod's resolver picks it
 * (`intelligenceRegistry.list` `isDefault`), with its version, how it was
 * chosen (`intelligenceRegistry.get`, its stored flag), its last health check
 * and Check now (`capabilities.checkHealth`). The pod sends its providers to
 * that service on every change; Send again re-sends them and says if the
 * service refused. Other registered services are listed, each opening its
 * page (`/intelligence/services/[id]`).
 *
 * Not shown: when the providers were last sent. The pod records no such time
 * (a push is logged, not stored), so the page offers the act instead of a
 * date it does not have.
 */

import { addToast, Button } from "@heroui/react";
import { ArrowUpRight, Plug, RefreshCw, Send } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { aiServiceHref } from "../../../../lib/console-nav";
import { formatRelative, readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import {
  answeringService,
  howChosen,
  serviceHealthPill,
  serviceStatePill,
} from "./intelligence-model";

export function ServiceTab() {
  const router = useRouter();
  const services = trpc.intelligenceRegistry.list.useQuery(undefined, {
    staleTime: 30_000,
  });

  useEffect(() => {
    if (services.isError) redirectToLoginIfUnauthorized(services.error);
  }, [services.isError, services.error]);

  if (services.isLoading)
    return (
      <SectionCard title="Answering now">
        <ResourceRowSkeleton count={2} />
      </SectionCard>
    );
  if (services.isError || !services.data)
    return (
      <SectionCard title="Answering now">
        <ResourceRowError
          message={`Couldn't read the AI services. ${services.error?.message ?? ""}`.trim()}
          onRetry={() => void services.refetch()}
        />
      </SectionCard>
    );

  const answering = answeringService(services.data);
  const others = services.data.filter((s) => s.id !== answering?.id);
  return (
    <div className="flex flex-col gap-6">
      {answering ? (
        <AnsweringCard id={answering.id} />
      ) : (
        <SectionCard title="Answering now">
          <ResourceRowEmpty message="No registered service is working, so the pod uses the address it was installed with. Register a service, or turn one on, to see it here." />
        </SectionCard>
      )}

      <SendProvidersCard />

      <SectionCard
        title="Other services"
        hint="Registered, but not the one a space without a pin uses"
        count={others.length}
      >
        {others.length === 0 ? (
          <ResourceRowEmpty message="None: this is the only service." />
        ) : (
          <div className="-mx-3 divide-y divide-foreground/[0.05]">
            {others.map((s) => (
              <ResourceRow
                key={s.id}
                Icon={Plug}
                primary={s.name}
                secondary={[s.serviceId, s.version].filter(Boolean).join(" · ")}
                status={serviceStatePill(s)}
                onSelect={() => router.push(aiServiceHref(s.id))}
              />
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function AnsweringCard({ id }: { id: string }) {
  const service = trpc.intelligenceRegistry.get.useQuery(
    { id },
    { staleTime: 30_000 }
  );
  const check = useCheckNow(() => void service.refetch());

  return (
    <SectionCard
      title="Answering now"
      hint="Every AI turn of a space with no service of its own goes here"
      actions={
        <Button
          size="sm"
          color="primary"
          radius="md"
          isLoading={check.isPending}
          isDisabled={!service.data}
          startContent={
            check.isPending ? null : <RefreshCw className="h-3 w-3" />
          }
          onPress={() =>
            service.data && check.mutate({ serviceId: service.data.serviceId })
          }
        >
          Check now
        </Button>
      }
    >
      {service.isLoading ? (
        <ResourceRowSkeleton count={1} />
      ) : service.isError || !service.data ? (
        <ResourceRowError
          message={`Couldn't read this service. ${service.error?.message ?? ""}`.trim()}
          onRetry={() => void service.refetch()}
        />
      ) : (
        <ServiceFacts service={service.data} />
      )}
    </SectionCard>
  );
}

/** The answering service's facts (also the shape the service page reads). */
export function ServiceFacts({
  service,
}: {
  service: {
    id: string;
    name: string;
    serviceId: string;
    version?: string | null;
    isDefault: boolean;
    lastHealthCheck?: string | Date | null;
    lastHealthStatus?: string | null;
  };
}) {
  const health = serviceHealthPill(service.lastHealthStatus);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[14px] font-medium text-foreground">
            {service.name}
          </span>
          <span className="truncate text-[11.5px] text-foreground/65">
            {service.serviceId}
          </span>
        </div>
        <StatusPill kind={health.kind} label={health.label} />
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-[10rem_1fr]">
        <dt className="text-[12px] text-foreground/65">Version</dt>
        <dd className="text-[12.5px] text-foreground">
          {service.version || "Not reported"}
        </dd>
        <dt className="text-[12px] text-foreground/65">How it was chosen</dt>
        <dd className="text-[12.5px] text-foreground">
          {howChosen(service.isDefault)}
        </dd>
        <dt className="text-[12px] text-foreground/65">Last check</dt>
        <dd className="text-[12.5px] text-foreground">
          {service.lastHealthCheck
            ? formatRelative(service.lastHealthCheck)
            : "Never"}
        </dd>
      </dl>
      <div>
        <Button
          as={Link}
          href={aiServiceHref(service.id)}
          size="sm"
          radius="md"
          variant="light"
          endContent={<ArrowUpRight className="h-3.5 w-3.5" />}
        >
          Open its page
        </Button>
      </div>
    </div>
  );
}

/** `capabilities.checkHealth`: pings the service, stores and says the verdict. */
export function useCheckNow(onDone: () => void) {
  return trpc.capabilities.checkHealth.useMutation({
    onSuccess: (r) => {
      onDone();
      addToast({
        title: r.isHealthy ? "It answers" : "It did not answer",
        color: r.isHealthy ? "default" : "warning",
      });
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: "Couldn't check the service",
        description: readableError(e.message),
        color: "danger",
      });
    },
  });
}

function SendProvidersCard() {
  const sync = trpc.aiProviders.sync.useMutation({
    onSuccess: (r) =>
      addToast({
        title: `Sent ${r.count} ${r.count === 1 ? "provider" : "providers"} to the service`,
        color: "default",
      }),
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: "The service did not take the providers",
        description: readableError(e.message),
        color: "danger",
      });
    },
  });
  return (
    <SectionCard
      title="Providers on the service"
      hint="Every change to a provider is sent to the service at once"
      actions={
        <Button
          size="sm"
          variant="flat"
          radius="md"
          isLoading={sync.isPending}
          startContent={sync.isPending ? null : <Send className="h-3 w-3" />}
          onPress={() => sync.mutate()}
        >
          Send again
        </Button>
      }
    >
      <p className="text-[12.5px] text-foreground/75">
        Send again after the service restarts, or when a provider seems missing
        there.
      </p>
    </SectionCard>
  );
}
