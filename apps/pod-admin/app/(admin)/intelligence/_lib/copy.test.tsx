/**
 * The add-provider form's words: plain ones ("Code", "API address"), in the
 * person's language, never "Provider ID" or "Base URL".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { catalogProblems } from "@synap-core/types/i18n";

const locale = vi.hoisted(() => ({ value: "en" as "en" | "fr" }));
vi.mock("../../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useConsoleLocale: () => locale.value,
    useT: (catalogs: Parameters<typeof createT>[1]) =>
      createT(locale.value, catalogs),
  };
});
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    aiProviders: {
      upsert: { useMutation: () => ({ isPending: false, mutate: () => {} }) },
    },
  },
}));
vi.mock("@heroui/react", () => {
  const Pass = ({ children }: { children?: unknown }) =>
    (typeof children === "function"
      ? (children as () => never)()
      : children) as never;
  return {
    addToast: () => {},
    Button: Pass,
    Input: ({ label }: { label: string }) => <label>{label}</label>,
    Modal: Pass,
    ModalBody: Pass,
    ModalContent: Pass,
    ModalFooter: Pass,
    ModalHeader: Pass,
  };
});

import { AddProviderModal } from "./add-provider-modal";
import { PROVIDER_CATALOGS } from "./copy";

const render = () =>
  renderToStaticMarkup(
    <AddProviderModal onClose={() => {}} onAdded={() => {}} />
  );

describe("the add-provider form", () => {
  it("has every word in both languages", () => {
    expect(catalogProblems(PROVIDER_CATALOGS)).toEqual([]);
  });

  it.each([
    ["en", "API address"],
    ["fr", "Adresse de l’API"],
  ] as const)("labels its fields in plain words (%s)", (lang, address) => {
    locale.value = lang;
    const html = render();
    expect(html).toContain(address);
    expect(html).toContain(">Code<");
    expect(html).not.toContain("Provider ID");
    expect(html).not.toContain("Base URL");
  });
});
