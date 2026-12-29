/** The member-settings request of `ApiClient`, split out of `client.ts` for its line ceiling; the client
 *  keeps the method name and delegates here. Must not import `./client`: the client imports it. */

import { sanitizeMemberText } from "moo-family-bookshelf-shared/api/entityText";
import { sanitizeFamilyMember } from "moo-family-bookshelf-shared/api/memberValidation";
import { sanitizeRecord } from "moo-family-bookshelf-shared/api/safeText";
import { ApiError } from "moo-family-bookshelf-shared/api/types";
import type {
  FamilyMember,
  MemberSettingsPayload,
} from "moo-family-bookshelf-shared/api/types";
import { unwrap } from "./envelopeHelpers";
import type { HttpVerbs } from "./httpVerbs";

/** Read as `unknown` until `sanitizeFamilyMember` checks it (`unwrap` first); an unusable payload
 *  throws, which every caller catches. See docs/architecture.md → API client 的回應處理. */
export async function patchMemberSettings(
  http: Pick<HttpVerbs, "patch">,
  familyId: string,
  uid: string,
  settings: MemberSettingsPayload,
): Promise<FamilyMember> {
  const res = await http.patch<unknown>(
    `/api/family/${familyId}/member/${uid}`,
    settings,
  );
  const member = sanitizeFamilyMember(unwrap(res));
  if (member === null) {
    throw new ApiError(
      "INVALID_RESPONSE",
      "response is not a valid family member",
    );
  }
  // Same two layers, same order as `getFamilyMembers`: the structural rebuild above, then the text
  // layer on the surviving record's declared-string fields.
  return sanitizeRecord(member, sanitizeMemberText);
}
