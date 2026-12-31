import type { Metadata } from "next";
import { DesktopPalette } from "./desktop-palette";

export const metadata: Metadata = { title: "Synap" };

/**
 * /desktop/palette: the command bar and nothing else, for the window Synap's
 * desktop app floats on the screen. Any member (`MEMBER_CONSOLE_PATHS`).
 */
export default function DesktopPalettePage() {
  return <DesktopPalette />;
}
