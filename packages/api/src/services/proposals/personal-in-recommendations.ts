/**
 * A recommendation is shown to the pod's admins: nothing in it is built from a
 * personal request of somebody else. With one admin, their own count.
 */
import {
  not,
  personalRequestSql,
  personalRequestVisibleWhere,
  type SQL,
} from "@synap/database";
import { resolvePodAdminUserIds } from "../capabilities/pod-owner.js";

export async function forThePodAdmins(): Promise<SQL> {
  const admins = await resolvePodAdminUserIds();
  return admins.length === 1
    ? personalRequestVisibleWhere(admins[0]!)
    : not(personalRequestSql());
}
