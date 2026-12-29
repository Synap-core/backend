"use client";

/**
 * "New role" and Duplicate: ONE door, `grantRoles.create` (founder's rule:
 * ask the minimum to exist, land on its page, configure there; no wizard).
 * A new role takes the first free name ("New role", "New role 2"…) and the
 * least a role may hold (the pod refuses an empty one); a duplicate copies
 * the role's permissions and where it reaches, under "<name> (copy)". Both
 * land on the new role's page.
 */

import { addToast } from "@heroui/react";
import { useRouter } from "next/navigation";
import { toGrantRoleInput, type GrantRole } from "@synap-core/types/grants";
import { readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { nextRoleName, roleHref, roleName } from "../../../_lib/access/roles";
import { PERMISSIONS_CATALOGS } from "./copy";

/** "New role": create it with the least a role may hold, then open it. */
export function useCreateRole(roles: readonly Pick<GrantRole, "name">[]) {
  const t = useT(PERMISSIONS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const create = trpc.grantRoles.create.useMutation({
    onSuccess: (role) => {
      void utils.grantRoles.list.invalidate();
      router.push(roleHref(role.id));
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: t("role.createFailed"),
        description: readableError(e.message),
        color: "danger",
      });
    },
  });
  const pending = create.isPending;
  return {
    isPending: pending,
    /**
     * A new role for people (a team role: it sees Records, and is given to a
     * person at the pod, a space or a project), or for agents and keys.
     */
    runFor: (who: "people" | "keys") =>
      create.mutate({
        name: nextRoleName(
          tr,
          roles.map((r) => r.name)
        ),
        grant: { permissions: ["entity.*.read"] },
        ...(who === "people" ? { forPeople: true } : {}),
      }),
    /** A new role, or a copy of `from` (Duplicate). */
    run: (from?: GrantRole) =>
      create.mutate(
        from
          ? // The role as it is (its permissions, where it reaches, its
            // lifetime), through the shared projection a mint of it gets.
            toGrantRoleInput(
              nextCopyName(
                t("role.copyName", { name: roleName(tr, from) }),
                roles
              ),
              from.stored ? from.description : "",
              from.grant
            )
          : {
              name: nextRoleName(
                tr,
                roles.map((r) => r.name)
              ),
              // A role holds at least one permission (the pod refuses an
              // empty one): it starts seeing Records, the least that reads.
              grant: { permissions: ["entity.*.read"] },
            }
      ),
  };
}

/** "Standard (copy)", else "Standard (copy) 2"… the first name not taken. */
function nextCopyName(
  base: string,
  roles: readonly Pick<GrantRole, "name">[]
): string {
  const taken = new Set(roles.map((r) => r.name.trim()));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}
