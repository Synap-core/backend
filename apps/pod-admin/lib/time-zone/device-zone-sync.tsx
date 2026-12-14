"use client";

/**
 * Sends the browser's time zone once per page load when the person's stored
 * zone is still the default (`deviceZoneToSend`). Mounted once in
 * `app/providers.tsx`, beside the language provider. Renders nothing; a
 * failed write is left for the next sign-in (the stored zone stays UTC, which
 * is what every door already reads).
 */

import { useEffect, useRef } from "react";
import { viewerTimeZone } from "@synap-core/types/time";
import { trpc } from "../trpc";
import { deviceZoneToSend } from "./device-zone";

export function DeviceTimeZoneSync(): null {
  // A public page (sign-in, invite) has no session: the read fails once.
  const me = trpc.users.me.useQuery(undefined, {
    staleTime: 300_000,
    retry: false,
  });
  const utils = trpc.useUtils();
  const setTimeZone = trpc.users.setTimeZone.useMutation({
    onSuccess: () => void utils.users.me.invalidate(),
  });
  const sent = useRef(false);
  const zone = deviceZoneToSend(me.data, viewerTimeZone());

  useEffect(() => {
    if (!zone || sent.current) return;
    sent.current = true;
    setTimeZone.mutate({ timeZone: zone, source: "device" });
  }, [zone, setTimeZone]);

  return null;
}
