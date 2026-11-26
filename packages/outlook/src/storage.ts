import {
  authToolPaths,
  ClerkhandError,
  jwtClaims,
  type ManagedAuthPaths,
  REFRESH_BUFFER_MS,
  readSecretJson,
  writeSecretJson,
} from "@clerkhand/core";

const SECONDS_TO_MS = 1000;
const SCHEMA = 1;
const SERVICE_ORIGIN = /^https:\/\/outlook\.(?:cloud\.microsoft|office\.com|office365\.com)$/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting header control characters is the point.
const CONTROL = /[\u0000-\u001f\u007f]/u;
const OUTLOOK_AUDIENCES = new Set([
  "https://outlook.office.com",
  "https://outlook.office.com/",
  "https://outlook.office365.com",
  "https://outlook.office365.com/",
  "https://outlook.cloud.microsoft",
  "https://outlook.cloud.microsoft/",
  "00000002-0000-0ff1-ce00-000000000000",
]);

export function authPaths(): ManagedAuthPaths {
  return authToolPaths("outlook-auth");
}
export type AuthPaths = ManagedAuthPaths;

export interface Credential {
  token: string;
  expiresAt: string;
  userId: string;
  tenantId: string;
  serviceOrigin: string;
  anchorMailbox?: string;
  displayName?: string;
  upn?: string;
}

/** A credential verified against Outlook on the web, with mailbox routing metadata. */
export interface StoredCredential {
  token: string;
  expiresAt: string;
  userId: string;
  tenantId: string;
  serviceOrigin: string;
  anchorMailbox: string;
  userEmail: string;
  userName: string;
  timeZone: string;
}

export function isServiceOrigin(value: unknown): value is string {
  return typeof value === "string" && SERVICE_ORIGIN.test(value);
}

function isSafeString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && !CONTROL.test(value);
}

function isOutlookAudience(aud: unknown): boolean {
  return typeof aud === "string" && OUTLOOK_AUDIENCES.has(aud.toLowerCase());
}

function resolveAnchor(
  anchorMailbox: string | undefined,
  puid: unknown,
  tenantId: string,
): string | undefined {
  if (isSafeString(anchorMailbox)) {
    return anchorMailbox.trim();
  }
  return isSafeString(puid) ? `PUID:${puid.trim()}@${tenantId}` : undefined;
}

/** Structure checking is not signature verification; whoami/discover validates online. */
export function outlookCredential(
  token: string,
  serviceOrigin: string,
  now: number,
  anchorMailbox?: string,
): Credential {
  if (!isServiceOrigin(serviceOrigin)) {
    throw new ClerkhandError("invalid_credential", "Refused an untrusted Outlook origin.");
  }
  const claims = jwtClaims(token);
  const oid = claims["oid"];
  const tid = claims["tid"];
  const exp = claims["exp"];
  if (
    !(
      isOutlookAudience(claims["aud"]) &&
      isSafeString(oid) &&
      isSafeString(tid) &&
      typeof exp === "number" &&
      Number.isFinite(exp)
    )
  ) {
    throw new ClerkhandError("invalid_credential", "Expected an Outlook work-account credential.");
  }
  if (exp * SECONDS_TO_MS <= now + REFRESH_BUFFER_MS) {
    throw new ClerkhandError(
      "invalid_credential",
      "Outlook credential is invalid or nearly expired.",
      { details: { nearExpiry: true } },
    );
  }
  const tenantId = tid.toLowerCase();
  const anchor = resolveAnchor(anchorMailbox, claims["puid"], tenantId);
  const name = claims["name"];
  const upn = claims["upn"] ?? claims["preferred_username"] ?? claims["unique_name"];
  return {
    token,
    expiresAt: new Date(exp * SECONDS_TO_MS).toISOString(),
    userId: oid.toLowerCase(),
    tenantId,
    serviceOrigin,
    ...(anchor ? { anchorMailbox: anchor } : {}),
    ...(isSafeString(name) ? { displayName: name.trim() } : {}),
    ...(isSafeString(upn) ? { upn: upn.trim() } : {}),
  };
}

function claimsMatchStored(
  token: string,
  userId: string,
  tenantId: string,
  expiresAt: string,
): boolean {
  const claims = jwtClaims(token);
  const oid = typeof claims["oid"] === "string" ? claims["oid"].toLowerCase() : "";
  const tid = typeof claims["tid"] === "string" ? claims["tid"].toLowerCase() : "";
  return (
    isOutlookAudience(claims["aud"]) &&
    oid === userId &&
    tid === tenantId &&
    typeof claims["exp"] === "number" &&
    Date.parse(expiresAt) === claims["exp"] * SECONDS_TO_MS
  );
}

export function loadCredential(path: string): StoredCredential | undefined {
  const file = readSecretJson(path);
  if (!file) {
    return undefined;
  }
  const {
    token,
    expiresAt,
    userId,
    tenantId,
    serviceOrigin,
    anchorMailbox,
    userEmail,
    userName,
    timeZone,
  } = file;
  const validStrings = [userId, tenantId, anchorMailbox, userEmail, userName, timeZone].every(
    isSafeString,
  );
  if (
    file["schema"] !== SCHEMA ||
    typeof token !== "string" ||
    typeof expiresAt !== "string" ||
    !validStrings ||
    !isServiceOrigin(serviceOrigin) ||
    !claimsMatchStored(token, userId as string, tenantId as string, expiresAt)
  ) {
    throw new ClerkhandError(
      "credential_file_invalid",
      "Managed credential file is invalid; nothing was replaced.",
    );
  }
  return {
    token,
    expiresAt,
    userId: userId as string,
    tenantId: tenantId as string,
    serviceOrigin,
    anchorMailbox: anchorMailbox as string,
    userEmail: userEmail as string,
    userName: userName as string,
    timeZone: timeZone as string,
  };
}

export function needsRefresh(credential: { expiresAt: string } | undefined, now: number): boolean {
  return !credential || Date.parse(credential.expiresAt) <= now + REFRESH_BUFFER_MS;
}

/** Atomic same-directory rename; failed writes leave the previous credential untouched. */
export function saveCredential(path: string, credential: StoredCredential): void {
  writeSecretJson(path, { schema: SCHEMA, ...credential });
}
