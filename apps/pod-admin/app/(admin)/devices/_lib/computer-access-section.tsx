"use client";

/**
 * "What it can do" on a computer's page (Access in pod admin P1, design 2A;
 * founder decision 4 of 29 Nov 2026: a device shows its computer's access,
 * plus "Agents here can have at most this"). One reading of the computer
 * (`access.forHolder`: its own keys, every area with its source) and the
 * agents it hosts, with Change for its owner or a pod admin (the Change
 * dialog, saved through `access.change`) and, after widening it, the
 * one-time offer to give its agents the same.
 *
 * "By kind…" opens the key editor's exact rows on the computer's own key
 * (`KeyPermissionsModal`, P0's door), when it holds one.
 */

import { useState } from "react";
import { AccessPanel } from "../../../_lib/access/access-panel";
import { KeyPermissionsModal } from "../../keys/_lib/key-permissions-modal";
import type { ComputerLike } from "./computer-model";

export function ComputerAccessSection({
  computer,
}: {
  computer: ComputerLike;
}) {
  const [byKind, setByKind] = useState(false);
  const ownKey = computer.key;
  return (
    <>
      <AccessPanel
        holder={{ kind: "computer", id: computer.id }}
        onByKind={ownKey ? () => setByKind(true) : undefined}
      />
      {byKind && ownKey ? (
        <KeyPermissionsModal
          keyId={ownKey.id}
          keyName={computer.name}
          confinedSpaceId={null}
          onClose={() => setByKind(false)}
        />
      ) : null}
    </>
  );
}
