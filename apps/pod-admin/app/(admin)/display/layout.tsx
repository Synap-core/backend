import type { ReactNode } from "react";
import { DisplayFrame } from "./_lib/display-frame";

/** Display: one header, the "Needs attention" strip, the tabs, a tab's page. */
export default function DisplayLayout({ children }: { children: ReactNode }) {
  return <DisplayFrame>{children}</DisplayFrame>;
}
