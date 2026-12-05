import type { ReactNode } from "react";
import { DisplayFrame } from "./_lib/display-frame";

/**
 * Display: one header, the "Needs attention" row, the sidebar of sections,
 * the one toolbar row and a place's page (`_lib/display-frame.tsx`).
 */
export default function DisplayLayout({ children }: { children: ReactNode }) {
  return <DisplayFrame>{children}</DisplayFrame>;
}
