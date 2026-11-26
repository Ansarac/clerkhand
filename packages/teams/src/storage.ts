import { join } from "node:path";
import {
  authToolPaths,
  ClerkhandError,
  jwtClaims,
  REFRESH_BUFFER_MS,
  readSecretJson,
  writeSecretJson,
} from "@clerkhand/core";

const SECONDS_TO_MS = 1000;
/** Teams chat service ("msg API"), one per region. The token is only ever sent to these hosts. */
const MESSAGE_API = /^https:\/\/(?:amer|emea|apac)\.ng\.msg\.teams\.microsoft\.com\/v1$/u;

export function authPaths() {
  const paths = authToolPaths("teams-auth");
  return {
    ...paths,
    /** Written by the agent-messenger era; removed after the next successful refresh. */
    legacyDir: join(paths.root, "messenger"),
  };
}
export type AuthPaths = ReturnType<typeof authPaths>;
export interface Credential {
  token: string;
  expiresAt: string;
  userId: string;
  tenantId: string;
  /** Display name from the sign-in token's `name` claim, when present. */
  displayName?: string;
}
/** A credential verified against Teams, with the chat service region it belongs to. */
export interface StoredCredential extends Credential {
  userName: string;
  messageApi: string;
}

export function isMessageApi(value: unknown): value is string {
  return typeof value === "string" && MESSAGE_API.test(value);
}

/** Structure checking is not signature verification; whoami validates the token with Teams. */
export function skypeCredential(token: string, tenantId: string, now: number): Credential {
  const claims = jwtClaims(token);
  const skypeId = claims["skypeid"];
  const exp = claims["exp"];
  if (typeof skypeId !== "string" || !skypeId.startsWith("orgid:") || typeof exp !== "number") {
    throw new ClerkhandError("invalid_credential", "Expected a work-account Skype credential.");
  }
  const userId = skypeId.slice("orgid:".length).toLowerCase();
  if (
    !(userId && tenantId && Number.isFinite(exp)) ||
    exp * SECONDS_TO_MS <= now + REFRESH_BUFFER_MS
  ) {
    throw new ClerkhandError(
      "invalid_credential",
      "Skype credential is invalid or nearly expired.",
    );
  }
  return { token, expiresAt: new Date(exp * SECONDS_TO_MS).toISOString(), userId, tenantId };
}

const SCHEMA = 2;
export function loadCredential(path: string): StoredCredential | undefined {
  const file = readSecretJson(path);
  if (!file) {
    return undefined;
  }
  const { token, expiresAt, userId, tenantId, userName, messageApi } = file;
  if (
    file["schema"] !== SCHEMA ||
    typeof token !== "string" ||
    typeof expiresAt !== "string" ||
    typeof userId !== "string" ||
    typeof tenantId !== "string" ||
    typeof userName !== "string" ||
    !isMessageApi(messageApi)
  ) {
    throw new ClerkhandError(
      "credential_file_invalid",
      "Managed credential file is invalid; nothing was replaced.",
    );
  }
  const claims = jwtClaims(token);
  if (
    claims["skypeid"] !== `orgid:${userId}` ||
    typeof claims["exp"] !== "number" ||
    Date.parse(expiresAt) !== claims["exp"] * SECONDS_TO_MS
  ) {
    throw new ClerkhandError(
      "credential_file_invalid",
      "Managed credential file is invalid; nothing was replaced.",
    );
  }
  return { token, expiresAt, userId, tenantId, userName, messageApi };
}

export function needsRefresh(credential: Credential | undefined, now: number): boolean {
  return !credential || Date.parse(credential.expiresAt) <= now + REFRESH_BUFFER_MS;
}

/** Atomic same-directory rename; failed writes leave the previous credential untouched. */
export function saveCredential(path: string, credential: StoredCredential): void {
  writeSecretJson(path, { schema: SCHEMA, ...credential });
}
