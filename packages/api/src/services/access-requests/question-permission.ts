import type { ExpectedOutput } from "@synap/playbooks";
export const ACCESS_ALLOWED_REF_PREFIX = "access_request:";
export const offersRealChoices = (_s: ExpectedOutput): boolean => false;
export const permissionNamedBy = (_s: ExpectedOutput): string | null => null;
export async function fileRequestForPermissionQuestions(
  _slots: readonly ExpectedOutput[]
): Promise<string | undefined> {
  return undefined;
}
export async function closeQuestionsAllowedBy(..._a: unknown[]): Promise<void> {}
