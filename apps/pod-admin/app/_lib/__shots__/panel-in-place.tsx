/**
 * A panel (`personalize/panel-host.tsx`) as the harness draws it. Beside its
 * button it is drawn in place (its portal, and its measured position, leave
 * the harness' host); the phone's sheet is HeroUI's own.
 *
 *   vi.mock("@heroui/react", async (importOriginal) =>
 *     (await import("<path>/__shots__/panel-in-place")).panelInPlace(
 *       await importOriginal()
 *     )
 *   );
 */
import {
  act,
  cloneElement,
  createContext,
  useContext,
  useEffect,
  type ReactElement,
  type ReactNode,
} from "react";

type HeroUI = typeof import("@heroui/react");

export function panelInPlace(real: HeroUI): HeroUI {
  const Panel = createContext({ isOpen: false, open: () => {} });
  return {
    ...real,
    Popover: (p: {
      isOpen: boolean;
      onOpenChange: (open: boolean) => void;
      children: ReactNode;
    }) => (
      <Panel value={{ isOpen: p.isOpen, open: () => p.onOpenChange(true) }}>
        <div className="flex flex-col items-end gap-2">{p.children}</div>
      </Panel>
    ),
    PopoverTrigger: (p: { children: ReactElement }) =>
      cloneElement(p.children as ReactElement<{ onPress: () => void }>, {
        onPress: useContext(Panel).open,
      }),
    PopoverContent: (p: { children: ReactNode; className?: string }) =>
      useContext(Panel).isOpen ? (
        <div
          className={`flex rounded-2xl bg-content1 shadow-medium ${p.className}`}
        >
          {p.children}
        </div>
      ) : null,
    Modal: (p: Parameters<HeroUI["Modal"]>[0]) => (
      <real.Modal
        {...p}
        disableAnimation
        portalContainer={
          document.querySelector<HTMLElement>("[data-shot-window]") ?? undefined
        }
      />
    ),
  } as unknown as HeroUI;
}

/** Presses each in turn, a row by its name (`data-share-row`) or by selector. */
export function Pressed({ at }: { at: readonly string[] }) {
  useEffect(() => {
    let stopped = false;
    void (async () => {
      for (const what of at) {
        const found = () =>
          document.querySelector<HTMLElement>(
            /^[a-z0-9-]+$/i.test(what) ? `[data-share-row="${what}"]` : what
          );
        for (let i = 0; i < 30 && !found() && !stopped; i++)
          await new Promise((r) => setTimeout(r, 2));
        if (stopped) return;
        await act(async () => found()?.click());
      }
    })();
    return () => {
      stopped = true;
    };
    // Once, when it is drawn.
  }, []);
  return null;
}
