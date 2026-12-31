"use client";

/**
 * Invite one person: their email and the spaces they get, in one invitation
 * with one link (the email is a bonus when the pod can send).
 */

import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Spinner,
} from "@heroui/react";
import { Mail } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { ResourceRowError } from "../../components/resource-row";
import { personError } from "../../../_lib/person-error";
import { useT } from "../../../../lib/i18n/locale-provider";
import type { InviteMailIssue } from "../../../_lib/object/share/page-people-model";
import { en, fr } from "./copy";
import { InviteLink, inviteUrl } from "./invite-link";
import { chosenSeats, InviteSpaces, type SpaceChoice } from "./invite-spaces";

const CATALOGS = { en, fr };

type InviteResult = {
  token: string;
  emailSent: boolean;
  emailIssue?: InviteMailIssue | null;
};

const freshChoice = (spaceId: string | null): SpaceChoice => ({
  ticked: new Set(spaceId ? [spaceId] : []),
  rights: new Map(),
});

export function AddPeopleModal({
  isOpen,
  onClose,
  spaceId = null,
  spaceName,
  email: initialEmail = "",
  excludeSpaceIds,
}: {
  isOpen: boolean;
  onClose: () => void;
  /** Opened from a space's people: that space is already ticked. */
  spaceId?: string | null;
  /** That space's name, to say it cannot be given. */
  spaceName?: string;
  /** Opened from a person's page: their address. */
  email?: string;
  /** Spaces they are already in: not offered. */
  excludeSpaceIds?: readonly string[];
}) {
  const t = useT(CATALOGS);
  const [email, setEmail] = useState(initialEmail);
  const [choice, setChoice] = useState<SpaceChoice>(() => freshChoice(spaceId));
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InviteResult | null>(null);
  const [sending, setSending] = useState(false);

  const utils = trpc.useUtils();
  const offered = trpc.workspaces.podInviteSpaces.useQuery(undefined, {
    enabled: isOpen,
  });
  useEffect(() => {
    if (offered.isError) redirectToLoginIfUnauthorized(offered.error);
  }, [offered.isError, offered.error]);

  const spaces = useMemo(
    () => offered.data?.filter((space) => !excludeSpaceIds?.includes(space.id)),
    [offered.data, excludeSpaceIds]
  );
  const seats = spaces ? chosenSeats(spaces, choice) : [];
  // A pod with no space to offer yet can still let somebody in; a person who
  // is already in all of them has nothing left to be given.
  const joinsPodOnly =
    spaces?.length === 0 && (excludeSpaceIds?.length ?? 0) === 0;

  // Opened for a space the reader may not give: nothing is sent without it.
  const refused =
    !!spaceId && !!spaces && !spaces.some((space) => space.id === spaceId);

  const createInvite = trpc.workspaces.createInvite.useMutation();

  async function handleSubmit() {
    setError(null);
    setSending(true);
    try {
      const data = await createInvite.mutateAsync({
        type: "pod",
        email: email.trim(),
        spaces: seats,
      });
      setResult({
        token: data.token,
        emailSent: data.emailSent,
        emailIssue: data.emailIssue,
      });
      void utils.workspaces.listInvites.invalidate();
    } catch (err) {
      setError(personError(err, t("add.failed")));
    } finally {
      setSending(false);
    }
  }

  function handleClose() {
    setEmail(initialEmail);
    setChoice(freshChoice(spaceId));
    setError(null);
    setResult(null);
    setSending(false);
    onClose();
  }

  const canSubmit =
    !!email.trim() &&
    !sending &&
    !refused &&
    (seats.length > 0 || joinsPodOnly);

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      placement="center"
      size="lg"
      scrollBehavior="inside"
      isDismissable={!sending}
    >
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1 border-b border-foreground/[0.06] px-6 py-4">
          <h2 className="type-body font-medium text-foreground">
            {t("add.title")}
          </h2>
          <p className="type-meta text-foreground/65">
            {t(result ? "add.lead.done" : "add.lead")}
          </p>
        </ModalHeader>

        <ModalBody className="gap-4 px-6 py-4">
          {result ? (
            <div className="flex flex-col gap-1.5">
              <div
                className={`rounded-md px-3 py-1.5 type-meta ring-1 ring-inset ${result.emailSent ? "bg-status-healthy/10 text-status-healthy ring-status-healthy/20" : "bg-foreground/[0.04] text-foreground/60 ring-foreground/10"}`}
              >
                {t(
                  `add.mail.${result.emailSent ? "sent" : (result.emailIssue ?? "not_sent")}`
                )}
              </div>
              <InviteLink url={inviteUrl(result.token)} />
            </div>
          ) : (
            <>
              <Input
                label={t("add.email")}
                type="email"
                placeholder={t("add.email.placeholder")}
                value={email}
                onValueChange={setEmail}
                radius="md"
                variant="flat"
                startContent={
                  <Mail className="h-3.5 w-3.5 text-foreground/40" />
                }
                isDisabled={sending}
              />

              {refused ? (
                <p role="alert" className="type-meta text-foreground/80">
                  {t("add.spaces.refused", {
                    name: spaceName ?? t("add.spaces.thisOne"),
                  })}
                </p>
              ) : spaces && spaces.length > 0 ? (
                <InviteSpaces
                  spaces={spaces}
                  choice={choice}
                  onChange={setChoice}
                  isDisabled={sending}
                />
              ) : spaces ? (
                <p className="type-meta text-foreground/65">
                  {t(joinsPodOnly ? "add.spaces.none" : "add.spaces.noneLeft")}
                </p>
              ) : offered.isError ? (
                <ResourceRowError
                  message={t("add.spaces.failed")}
                  onRetry={() => void offered.refetch()}
                />
              ) : (
                <div className="h-20 rounded-md bg-foreground/[0.04] shimmer-pulse" />
              )}

              {error ? <ResourceRowError message={error} /> : null}
            </>
          )}
        </ModalBody>

        <ModalFooter className="border-t border-foreground/[0.06] px-6 py-3">
          <Button
            variant="flat"
            radius="md"
            size="sm"
            onPress={handleClose}
            isDisabled={sending}
          >
            {t(result ? "add.done" : "add.cancel")}
          </Button>
          {!result ? (
            <Button
              color="primary"
              variant="solid"
              radius="md"
              size="sm"
              onPress={() => void handleSubmit()}
              isDisabled={!canSubmit}
              startContent={sending ? <Spinner size="sm" /> : null}
            >
              {t(sending ? "add.sending" : "add.send")}
            </Button>
          ) : null}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
