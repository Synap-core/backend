"use client";

/**
 * "New role" asks ONE thing: what it is for (people, or agents and keys). It
 * creates the role and the page it lands on is where the role is built (no
 * wizard; founder, team roles, 29 Dec 2026). A role for people is a team
 * role: given to a person at the pod, a space or a project, and followed live.
 */

import { Radio, RadioGroup } from "@heroui/react";
import { useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { ConfirmModal } from "../../components/confirm-modal";

export type RoleFor = "people" | "keys";

export function NewRoleDialog({
  isOpen,
  onClose,
  onCreate,
  isPending,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (who: RoleFor) => void;
  isPending: boolean;
}) {
  const tr = useT(ROLES_CATALOGS);
  const [who, setWho] = useState<RoleFor>("people");
  return (
    <ConfirmModal
      isOpen={isOpen}
      onClose={onClose}
      onConfirm={() => onCreate(who)}
      title={tr("team.new.title")}
      consequence={tr("team.new.question")}
      confirmLabel={tr("team.new.create")}
      confirmColor="primary"
      isPending={isPending}
    >
      <RadioGroup
        aria-label={tr("team.new.question")}
        value={who}
        onValueChange={(v) => setWho(v as RoleFor)}
        isDisabled={isPending}
      >
        <Radio value="people" description={tr("team.new.people.line")}>
          {tr("team.new.people")}
        </Radio>
        <Radio value="keys" description={tr("team.new.keys.line")}>
          {tr("team.new.keys")}
        </Radio>
      </RadioGroup>
    </ConfirmModal>
  );
}
