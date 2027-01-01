/**
 * /my-vault — moved to Accounts → Secrets (`/accounts#secrets`, P2 slice 6),
 * where a new secret can also be added. Kept as a redirect for old links and
 * the desktop's vault place (`DESKTOP_PLACE_CONSOLE_PAGE`). One secret's page
 * stays `/my-vault/<id>`.
 */
import { redirect } from "next/navigation";

export default function MyVaultPage(): never {
  redirect("/accounts#secrets");
}
