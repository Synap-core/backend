"use client";

/**
 * The first step's act: opens the console's own sheet for that type, in this
 * space. A type is made ("New ‹type›"), a role is worn ("Mark someone as"),
 * the rule of the type's own page. Which one is asked only on the press.
 */
import { useState } from "react";
import { Button } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import {
  MarkSheet,
  NewRecordSheet,
} from "../../../(admin)/kinds/_lib/kind-sheets";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { personError } from "../../person-error";
import type { HomeFirstStep } from "./model";

export function AddRecordButton({
  step,
  workspaceId,
  quiet = false,
  onClosed,
}: {
  step: HomeFirstStep;
  workspaceId: string;
  /** Not the page's next move: its one filled button is elsewhere. */
  quiet?: boolean;
  /** The sheet closed: the Home may hold one record more. */
  onClosed: () => void;
}) {
  const [asked, setAsked] = useState(false);
  const type = trpc.profiles.get.useQuery(
    { identifier: step.type },
    {
      enabled: asked,
      retry: false,
      staleTime: 60_000,
      trpc: { context: { workspaceId } },
    }
  );
  const Sheet =
    (type.data?.profile as { profileKind?: string | null } | undefined)
      ?.profileKind === "role"
      ? MarkSheet
      : NewRecordSheet;
  return (
    <>
      <Button
        {...(quiet
          ? { size: "sm" as const, variant: "flat" as const }
          : { color: "primary" as const })}
        radius="md"
        isLoading={asked && type.isLoading}
        onPress={() => {
          setAsked(true);
          if (type.isError) void type.refetch();
        }}
      >
        {step.button}
      </Button>
      {asked && type.isError && (
        <ResourceRowError compact message={personError(type.error)} />
      )}
      {asked && type.data && (
        <Sheet
          slug={step.type}
          name={step.typeName}
          workspaceId={workspaceId}
          onClose={() => {
            setAsked(false);
            onClosed();
          }}
        />
      )}
    </>
  );
}
