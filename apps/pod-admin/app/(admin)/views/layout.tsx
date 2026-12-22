import type { ReactNode } from "react";
import { PlaceFrame } from "../display/_lib/display-frame";

/** Views: one header, the search and filter row, then the list. */
export default function ViewsLayout({ children }: { children: ReactNode }) {
  return <PlaceFrame>{children}</PlaceFrame>;
}
