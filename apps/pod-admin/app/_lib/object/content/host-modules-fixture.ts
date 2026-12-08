/**
 * Test support: a renderer bundle's host-module set as the console reads it
 * (decision a2e3315c). It answers what the pod would: the manifest
 * (`renderers.hostModuleManifest`, each module's sha256 of its source), and
 * each module already downloaded through the REAL shared downloads
 * (`fetchHostModule`, with a fetch that answers the source), so a static
 * render sees the set ready, exactly as a page does once its downloads
 * settled. Starts from no download at all.
 */

import {
  fetchHostModule,
  forgetHostModuleDownloads,
  type HostModuleManifest,
} from "./host-module-fetch";

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function installHostModulesForTest(
  modules: Record<string, string>,
  { setSha256 = "s1", kitExports = [] as readonly string[] } = {}
): Promise<HostModuleManifest> {
  forgetHostModuleDownloads();
  const entries: Array<{ module: string; sha256: string }> = [];
  for (const [module, source] of Object.entries(modules)) {
    const sha256 = await sha256Hex(source);
    await fetchHostModule(
      sha256,
      "https://pod.test",
      async () => new Response(source)
    );
    entries.push({ module, sha256 });
  }
  return { setSha256, kitExports, modules: entries };
}
