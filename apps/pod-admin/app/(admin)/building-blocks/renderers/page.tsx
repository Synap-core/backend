import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { settingsHref } from "../../../../lib/console-nav";
import {
  CONSOLE_ROLE_HEADER,
  parseConsoleRole,
} from "../../../../lib/route-policy";
import RenderersPage from "../../display/blocks/renderers/renderers-page";
import {
  RENDERERS_TAB_PARAM,
  WHO_DRAWS_TAB,
} from "../../display/renderers/_lib/packs-model";

/**
 * Building blocks › Renderers (`renderers-page.tsx`), read by everyone. Its
 * old tab "Who draws what" was the controls, now Settings': an old link to it
 * takes an admin there. A member, who cannot open them, reads this page.
 */
export default async function BlocksRenderersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const tab = (await searchParams)[RENDERERS_TAB_PARAM];
  if (tab === WHO_DRAWS_TAB) {
    const role = parseConsoleRole((await headers()).get(CONSOLE_ROLE_HEADER));
    if (role === "admin") {
      redirect(
        `${settingsHref("renderers")}?${RENDERERS_TAB_PARAM}=${WHO_DRAWS_TAB}`
      );
    }
  }
  return <RenderersPage />;
}
