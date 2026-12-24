"use client";

/**
 * Add an AI provider: the minimum for it to exist (id, name, base URL, its
 * key, order), then its own page to configure the rest (object creation:
 * ask the minimum, land on the detail page). Saved through
 * `aiProviders.upsert`, which sends every provider to the AI service.
 *
 * `preset` fills the form for a known provider (setting up dictation offers
 * Groq and OpenAI, `voice-setup-model.ts`): the person adds only the key.
 */

import {
  addToast,
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { readableError } from "../../../../lib/format";
import { trpc } from "../../../../lib/trpc";

interface Draft {
  providerId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  priority: string;
}

const EMPTY: Draft = {
  providerId: "",
  name: "",
  baseUrl: "",
  apiKey: "",
  priority: "10",
};

export function AddProviderModal({
  onClose,
  onAdded,
  preset,
}: {
  onClose: () => void;
  onAdded: (providerId: string) => void;
  /** The fields a known provider fills in advance; each stays editable. */
  preset?: Partial<Draft>;
}) {
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<Draft>({ ...EMPTY, ...preset });
  const upsert = trpc.aiProviders.upsert.useMutation({
    onSuccess: (row) => {
      void utils.aiProviders.list.invalidate();
      void utils.aiProviders.selectable.invalidate();
      addToast({ title: `${row.name} added`, color: "default" });
      onAdded(row.providerId);
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: "Couldn't add the provider",
        description: readableError(e.message),
        color: "danger",
      });
    },
  });

  const set = (field: keyof Draft) => (value: string) =>
    setDraft((d) => ({ ...d, [field]: value }));
  const ready =
    draft.providerId.trim() !== "" &&
    draft.name.trim() !== "" &&
    draft.baseUrl.trim() !== "";

  function save() {
    const priority = Number.parseInt(draft.priority, 10);
    upsert.mutate({
      providerId: draft.providerId.trim(),
      name: draft.name.trim(),
      baseUrl: draft.baseUrl.trim(),
      ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      ...(Number.isNaN(priority) ? {} : { priority }),
    });
  }

  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="md">
      <ModalContent className="bg-background">
        <ModalHeader className="flex flex-col gap-0.5 px-5 pt-5 pb-2">
          <span className="text-[14px] font-medium text-foreground">
            Add provider
          </span>
          <span className="text-[11.5px] text-foreground/65">
            Any OpenAI-compatible API. Its models and the rest are set on its
            page.
          </span>
        </ModalHeader>
        <ModalBody className="flex flex-col gap-3 px-5 py-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Provider ID"
              placeholder="openrouter"
              size="sm"
              variant="bordered"
              radius="md"
              value={draft.providerId}
              onValueChange={set("providerId")}
              isDisabled={upsert.isPending}
              description="Cannot be changed later"
              isRequired
            />
            <Input
              label="Name"
              placeholder="OpenRouter"
              size="sm"
              variant="bordered"
              radius="md"
              value={draft.name}
              onValueChange={set("name")}
              isDisabled={upsert.isPending}
              isRequired
            />
          </div>
          <Input
            label="Base URL"
            placeholder="https://openrouter.ai/api/v1"
            size="sm"
            variant="bordered"
            radius="md"
            value={draft.baseUrl}
            onValueChange={set("baseUrl")}
            isDisabled={upsert.isPending}
            isRequired
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_8rem]">
            <Input
              label="API key"
              placeholder="sk-…"
              type="password"
              autoComplete="off"
              size="sm"
              variant="bordered"
              radius="md"
              value={draft.apiKey}
              onValueChange={set("apiKey")}
              isDisabled={upsert.isPending}
              description="Stored encrypted, never shown again"
            />
            <Input
              label="Order"
              type="number"
              size="sm"
              variant="bordered"
              radius="md"
              value={draft.priority}
              onValueChange={set("priority")}
              isDisabled={upsert.isPending}
              description="Lower is tried first"
            />
          </div>
        </ModalBody>
        <ModalFooter className="flex justify-end gap-2 px-5 pb-5 pt-2">
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={onClose}
            isDisabled={upsert.isPending}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            color="primary"
            radius="md"
            isLoading={upsert.isPending}
            isDisabled={!ready}
            onPress={save}
          >
            Add provider
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
