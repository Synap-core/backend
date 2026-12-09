"use client";

import { useState } from "react";
import { Button, Textarea } from "@heroui/react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";

/**
 * "Something else…": ONE quiet door; the field and Send open only when it is
 * tapped. The person's words go to `onSend`.
 */
export function OwnWords({
  busy,
  pending = false,
  onSend,
}: {
  busy: boolean;
  pending?: boolean;
  onSend: (words: string) => void;
}) {
  const rt = useT(REQUEST_CATALOGS);
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  if (!open) {
    return (
      <div>
        <Button
          size="sm"
          variant="light"
          className="-ml-2 min-h-8 text-foreground/80"
          isDisabled={busy}
          onPress={() => setOpen(true)}
          data-ask-other-door=""
        >
          {rt("ask.other")}
        </Button>
      </div>
    );
  }
  return (
    <div data-ask-other="" className="flex flex-col gap-2">
      <Textarea
        size="sm"
        minRows={1}
        label={rt("ask.ownAnswer")}
        value={words}
        onValueChange={setWords}
        isDisabled={busy}
        autoFocus
      />
      <div>
        <Button
          size="sm"
          variant="bordered"
          className="min-h-8"
          isLoading={pending}
          isDisabled={busy || words.trim().length === 0}
          onPress={() => onSend(words.trim())}
        >
          {rt("ask.send")}
        </Button>
      </div>
    </div>
  );
}
