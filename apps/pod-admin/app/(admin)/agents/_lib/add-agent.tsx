"use client";

/**
 * "Add agent", the Agents list's one primary (founder, 10–11 Dec 2026):
 * first, how it runs; then the one next step for that way (ui-composition
 * §12: the current choice and one door, step by step).
 *
 *  - On a computer → where agents are added: the person's computer's page
 *    (its "Add agent", `machines.addAgent`, PR #1833) when they have one,
 *    Devices when they have several; with none, the one command that
 *    connects a computer first (`SETUP_COMMAND`).
 *  - Connects by itself → the one command an AI app's computer runs to
 *    connect it (`AGENT_CONNECT_COMMAND`); the agent then waits for the
 *    person's OK in Review.
 *
 * Managed by Synap is not offered: the pod makes its own agents, a person
 * adds none (an option that cannot apply is absent, never disabled).
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AGENT_CONNECT_COMMAND } from "@synap-core/types/agents";
import { resolveAgentRunsOnLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { computerHref, navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { CommandLine } from "../../../_lib/command-line";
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
  const [step, setStep] = useState<null | "setup" | "connect">(null);

  const pick = (way: AddAgentWay) => {
    const next = addAgentNextStep(way, computers);
    if (next.kind === "page")
      router.push(
        next.computerId ? computerHref(next.computerId) : navHref("computers")
      );
    else setStep(next.kind);
  };

  return (
    <>
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            size="sm"
            radius="md"
            color="primary"
            aria-label={t("add.button")}
            startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
            // On a phone the + alone, so the one control row fits.
            className="min-w-0 px-2.5 sm:px-3"
          >
            <span className="hidden sm:inline">{t("add.button")}</span>
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("add.menu")}
          onAction={(key) => pick(String(key) as AddAgentWay)}
        >
          <DropdownItem
            key="computer"
            description={t("add.computer.description")}
          >
            {resolveAgentRunsOnLabel("computer")}
          </DropdownItem>
          <DropdownItem key="self" description={t("add.self.description")}>
            {resolveAgentRunsOnLabel("self")}
          </DropdownItem>
        </DropdownMenu>
      </Dropdown>
      <Modal isOpen={step !== null} onClose={() => setStep(null)} size="md">
        <ModalContent>
          <ModalHeader className="text-[15px]">
            {step === "setup"
              ? t("add.computer.none.title")
              : t("add.self.title")}
          </ModalHeader>
          <ModalBody className="gap-3">
            <p className="text-[12.5px] text-foreground/75">
              {step === "setup"
                ? t("add.computer.none.body")
                : t("add.self.body")}
            </p>
            <CommandLine
              command={step === "setup" ? SETUP_COMMAND : AGENT_CONNECT_COMMAND}
            />
          </ModalBody>
          <ModalFooter>
            <Button size="sm" radius="md" onPress={() => setStep(null)}>
              {t("add.close")}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
