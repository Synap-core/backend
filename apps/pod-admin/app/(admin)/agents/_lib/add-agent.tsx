"use client";

/**
 * "Add agent", the Agents list's one primary (founder, 10-11 Dec 2026): the
 * tile grid first ("Connect your AI", the same `ConnectAgentGrid` the
 * onboarding steps draw). A tile that connects by itself uses its own way
 * (link, command, steps); a tile that needs a computer asks where it runs
 * UNDER the chosen tile and completes through `machines.addAgent` with its
 * `templateSlug` (the person's click is the approval). "Another kind of
 * agent" keeps the earlier two-way door for an agent no tile names:
 *
 *  - On a computer: the person's computer's page (its "Add agent") when they
 *    have one, Devices when they have several; with none, the one command
 *    that connects a computer first (`SETUP_COMMAND`).
 *  - Connects by itself: the one command an AI app's computer runs
 *    (`AGENT_CONNECT_COMMAND`); the agent then waits for the person's OK.
 *
 * Managed by Synap is not offered: the pod makes its own agents, a person
 * adds none (an option that cannot apply is absent, never disabled).
 */

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
  Spinner,
} from "@heroui/react";
import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import Link from "next/link";
import { AGENT_CONNECT_COMMAND } from "@synap-core/types/agents";
import { resolveAgentRunsOnLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { computerHref, navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { CommandLine } from "../../../_lib/command-line";
import { ConnectAgentGrid } from "../../../_lib/connect-agent/ConnectAgentGrid";
import type { PickerTemplate } from "../../../_lib/connect-agent/_lib/grid-model";
import { useAddAgentToComputer } from "../../../_lib/presence/use-sensitive-actions";
import { ResourceRowError } from "../../components/resource-row";
import { SETUP_COMMAND } from "../../devices/_lib/computer-model";
import { addAgentNextStep, type AddAgentWay } from "./agent-roster";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function AddAgentButton() {
  const t = useT(CATALOGS);
  const router = useRouter();
  // The person's own computers: where an agent on a computer is added.
  const computers = trpc.machines.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const [view, setView] = useState<null | "grid" | "way" | "setup" | "connect">(
    null
  );

  const pick = (way: AddAgentWay) => {
    const next = addAgentNextStep(way, computers);
    if (next.kind === "page") {
      setView(null);
      router.push(
        next.computerId ? computerHref(next.computerId) : navHref("computers")
      );
    } else setView(next.kind);
  };
  const close = () => setView(null);
  const title =
    view === "setup"
      ? t("add.computer.none.title")
      : view === "connect"
        ? t("add.self.title")
        : view === "way"
          ? t("add.menu")
          : t("add.title");

  return (
    <>
      <Button
        size="sm"
        radius="md"
        color="primary"
        aria-label={t("add.button")}
        startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
        // On a phone the + alone, so the one control row fits.
        className="min-w-0 px-2.5 sm:px-3"
        onPress={() => setView("grid")}
      >
        <span className="hidden sm:inline">{t("add.button")}</span>
      </Button>
      <Modal
        isOpen={view !== null}
        onClose={close}
        size="md"
        scrollBehavior="inside"
      >
        <ModalContent>
          <ModalHeader className="type-body">{title}</ModalHeader>
          <ModalBody className="gap-3">
            {view === "grid" ? (
              <ConnectAgentGrid
                audience="admin"
                finish={{ label: t("add.close"), onPress: close }}
                computerBody={(template) => (
                  <AddOnComputer template={template} onDone={close} />
                )}
                footer={
                  <div>
                    <Button
                      size="sm"
                      variant="light"
                      radius="md"
                      onPress={() => setView("way")}
                    >
                      {t("add.custom")}
                    </Button>
                  </div>
                }
              />
            ) : view === "way" ? (
              <div className="flex flex-col gap-2">
                <Button
                  variant="flat"
                  radius="md"
                  className="h-auto justify-start py-2 text-left"
                  onPress={() => pick("computer")}
                >
                  <span className="flex flex-col items-start">
                    <span>{resolveAgentRunsOnLabel("computer")}</span>
                    <span className="type-meta text-foreground/65">
                      {t("add.computer.description")}
                    </span>
                  </span>
                </Button>
                <Button
                  variant="flat"
                  radius="md"
                  className="h-auto justify-start py-2 text-left"
                  onPress={() => pick("self")}
                >
                  <span className="flex flex-col items-start">
                    <span>{resolveAgentRunsOnLabel("self")}</span>
                    <span className="type-meta text-foreground/65">
                      {t("add.self.description")}
                    </span>
                  </span>
                </Button>
              </div>
            ) : view === "setup" || view === "connect" ? (
              <>
                <p className="type-caption text-foreground/75">
                  {view === "setup"
                    ? t("add.computer.none.body")
                    : t("add.self.body")}
                </p>
                <CommandLine
                  command={
                    view === "setup" ? SETUP_COMMAND : AGENT_CONNECT_COMMAND
                  }
                />
              </>
            ) : null}
          </ModalBody>
          {view === "way" || view === "setup" || view === "connect" ? (
            <ModalFooter>
              <Button size="sm" radius="md" onPress={close}>
                {t("add.close")}
              </Button>
            </ModalFooter>
          ) : null}
        </ModalContent>
      </Modal>
    </>
  );
}

/**
 * The how-it-runs question for a tile that needs a computer, under the chosen
 * tile: which computer, then `machines.addAgent` with the template's slug (the
 * click is the approval; the computer makes the agent and it waits for the
 * person's OK). A failed computers read is said with a retry, never "none".
 * The pod's own refusal (installs off, the program is elsewhere) is read on
 * the computer's page, named here.
 */
function AddOnComputer({
  template,
  onDone,
}: {
  template: PickerTemplate;
  onDone: () => void;
}) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const computers = trpc.machines.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  // The computer the click named, read when its add is accepted.
  const target = useRef("");
  const add = useAddAgentToComputer({
    onSuccess: async () => {
      await utils.machines.invalidate();
      setAdded(target.current);
    },
  });

  if (computers.isError)
    return (
      <ResourceRowError
        message={t("add.onComputer.listFailed")}
        retrying={computers.isFetching}
        onRetry={() => void computers.refetch()}
      />
    );
  if (!computers.data)
    return (
      <p role="status" className="flex items-center gap-2">
        <Spinner size="sm" />
      </p>
    );
  if (computers.data.length === 0)
    return (
      <div className="flex flex-col gap-2">
        <p className="type-caption text-foreground/75">
          {t("add.computer.none.body")}
        </p>
        <CommandLine command={SETUP_COMMAND} />
      </div>
    );

  const list = computers.data;
  const machine = list.find((c) => c.id === (chosen ?? list[0]!.id))!;
  if (added)
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="status" className="type-caption text-foreground/80">
          {t("add.onComputer.added", { computer: added })}
        </p>
        <Button size="sm" color="primary" radius="md" onPress={onDone}>
          {t("add.close")}
        </Button>
      </div>
    );

  return (
    <section className="flex flex-col items-start gap-2">
      <h2 className="type-row-title font-medium text-foreground">
        {t("add.onComputer.title")}
      </h2>
      {list.length > 1 ? (
        <Select
          size="sm"
          label={t("add.onComputer.pick")}
          selectedKeys={[machine.id]}
          disallowEmptySelection
          onSelectionChange={(keys) => {
            const k = [...keys][0];
            if (k !== undefined) setChosen(String(k));
          }}
        >
          {list.map((c) => (
            <SelectItem key={c.id}>{c.name}</SelectItem>
          ))}
        </Select>
      ) : null}
      {add.error ? (
        <div className="flex flex-col items-start gap-1">
          <p role="alert" className="type-caption text-status-down">
            {t("add.onComputer.failed", { computer: machine.name })}
          </p>
          <Button
            as={Link}
            href={computerHref(machine.id)}
            size="sm"
            variant="light"
            radius="md"
          >
            {t("add.onComputer.open", { computer: machine.name })}
          </Button>
        </div>
      ) : null}
      <Button
        size="sm"
        color="primary"
        radius="md"
        isLoading={add.isPending}
        onPress={() => {
          target.current = machine.name;
          add.mutate({ machineId: machine.id, templateSlug: template.slug });
        }}
      >
        {t("add.onComputer.submit", { computer: machine.name })}
      </Button>
    </section>
  );
}
