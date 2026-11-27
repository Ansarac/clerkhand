import { setTimeout } from "node:timers/promises";
import {
  ClerkhandError,
  type Driver,
  protectDirectory,
  REFRESH_BUFFER_MS,
  record,
} from "@clerkhand/core";
import { discover } from "./api.js";
import { invalidateAccessTokens } from "./auth-cache.js";
import type { Fetch } from "./protocol.js";
import {
  type AuthPaths,
  type Credential,
  isServiceOrigin,
  loadCredential,
  outlookCredential,
  saveCredential,
} from "./storage.js";

const SERVICE_PATH = "/owa/service.svc";
const MAIL_URL = "https://outlook.cloud.microsoft/mail/";
const POLL_MS = 1000;
const HTTP_OK = 200;
const BEARER = /^Bearer\s+(?<token>\S+)$/iu;
const CAPABILITIES = {
  folders: true,
  messages: true,
  thread: true,
  find: true,
  draft: true,
  triage: true,
  attachments: true,
  send: false,
};

export interface AuthOptions {
  headed: boolean;
  waitSeconds: number;
}
export interface AuthDependencies {
  driver: (headed: boolean) => Driver;
  fetch: Fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  profileBusy: (profileDir: string) => Promise<boolean>;
}

export function isServiceRequest(value: unknown): boolean {
  const request = record(value);
  if (
    request["method"] !== "POST" ||
    request["status"] !== HTTP_OK ||
    typeof request["url"] !== "string"
  ) {
    return false;
  }
  try {
    const url = new URL(request["url"]);
    return isServiceOrigin(url.origin) && url.pathname === SERVICE_PATH;
  } catch {
    return false;
  }
}

function headerValue(headers: Record<string, unknown>, name: string): string | undefined {
  const match = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return typeof match?.[1] === "string" ? match[1] : undefined;
}

/** Extracts and validates the Bearer credential from an accepted Outlook `service.svc` request. */
export function credentialFromDetail(value: unknown, now: number): Credential {
  const detail = record(value);
  if (!isServiceRequest(detail) || typeof detail["url"] !== "string") {
    throw new ClerkhandError(
      "auth_response_invalid",
      "Outlook authentication request is missing or changed.",
    );
  }
  const { origin } = new URL(detail["url"]);
  const headers = record(detail["headers"]);
  const authorization = headerValue(headers, "authorization");
  const token = authorization ? BEARER.exec(authorization)?.groups?.["token"] : undefined;
  if (!token) {
    throw new ClerkhandError(
      "auth_identity_unavailable",
      "Outlook request did not carry a Bearer credential.",
    );
  }
  return outlookCredential(token, origin, now, headerValue(headers, "x-anchormailbox"));
}

export function authStatus(credential: { expiresAt: string } | undefined, now: number) {
  const expired = !credential || Date.parse(credential.expiresAt) <= now;
  return {
    authenticated: !expired,
    verified: false,
    expiresAt: credential?.expiresAt ?? null,
    refreshNeeded: !credential || Date.parse(credential.expiresAt) <= now + REFRESH_BUFFER_MS,
    capabilities: CAPABILITIES,
  };
}

/** Caller holds the operation lock. Always close only the browser this invocation owns. */
export async function refreshCredential(
  paths: AuthPaths,
  options: AuthOptions,
  deps: AuthDependencies,
) {
  const previous = loadCredential(paths.credentialsPath);
  if (await deps.profileBusy(paths.profileDir)) {
    throw new ClerkhandError(
      "profile_busy",
      "The dedicated Outlook profile is already open. Close it yourself before refreshing.",
    );
  }
  await protectDirectory(paths.profileDir);
  const driver = deps.driver(options.headed);
  let owned = false;
  try {
    const opened = record(await driver.run(["open", "about:blank"]));
    const lifecycle = record(opened["lifecycle"]);
    if (lifecycle["reused"] === true && lifecycle["launched"] !== true) {
      throw new ClerkhandError(
        "profile_busy",
        "An existing browser session owns the authentication profile.",
      );
    }
    owned = true;
    // Attach capture before navigation; cached mailbox loads emit service.svc calls immediately.
    await driver.run(["network", "requests", "--clear"]);
    await driver.run(["open", MAIL_URL]);
    const credential = await captureCredential(driver, options.waitSeconds, deps);
    if (
      previous &&
      (previous.userId !== credential.userId || previous.tenantId !== credential.tenantId)
    ) {
      throw new ClerkhandError(
        "auth_identity_changed",
        "The browser is signed into another account. The managed credential was kept; use a separate CLERKHAND_HOME for that account.",
      );
    }
    return await validateAndSave(paths, credential, deps.fetch);
  } catch (error) {
    if (error instanceof ClerkhandError && !error.code.startsWith("browser_")) {
      throw error;
    }
    // biome-ignore lint/style/useErrorCause: browser diagnostics can contain authentication headers and responses.
    throw new ClerkhandError(
      "auth_browser_error",
      "The authentication browser failed. The previous credential was kept; raw browser diagnostics were suppressed.",
    );
  } finally {
    if (owned) {
      await driver.run(["close"]).catch(() => undefined);
    }
  }
}

async function inspectCaptured(
  driver: Driver,
  request: unknown,
  now: number,
  canInvalidate: boolean,
): Promise<{ credential?: Credential; reloaded: boolean }> {
  const id = record(request)["requestId"];
  if (typeof id !== "string") {
    throw new ClerkhandError(
      "auth_response_invalid",
      "Outlook authentication request has no identifier.",
    );
  }
  try {
    return {
      credential: credentialFromDetail(await driver.run(["network", "request", id]), now),
      reloaded: false,
    };
  } catch (error) {
    const nearExpiry =
      error instanceof ClerkhandError && record(error.details)["nearExpiry"] === true;
    if (
      nearExpiry &&
      canInvalidate &&
      record(await driver.evaluate(invalidateAccessTokens, undefined))["invalidated"] === true
    ) {
      await driver.run(["network", "requests", "--clear"]);
      await driver.run(["reload"]);
      return { reloaded: true };
    }
    throw error;
  }
}

async function captureCredential(
  driver: Driver,
  waitSeconds: number,
  deps: AuthDependencies,
): Promise<Credential> {
  const deadline = deps.now() + waitSeconds * POLL_MS;
  let invalidated = false;
  while (deps.now() < deadline) {
    const captured = record(await driver.run(["network", "requests", "--filter", SERVICE_PATH]));
    const requests = captured["requests"];
    const request = Array.isArray(requests)
      ? [...requests].reverse().find(isServiceRequest)
      : undefined;
    if (request) {
      const outcome = await inspectCaptured(driver, request, deps.now(), !invalidated);
      if (outcome.credential) {
        return outcome.credential;
      }
      invalidated = outcome.reloaded;
    }
    await deps.sleep(POLL_MS);
  }
  throw new ClerkhandError(
    "login_required",
    "Sign in to Outlook using clerkhand-outlook auth refresh --headed --wait 180, then let the command finish. Tenant restrictions must be resolved through normal IT approval.",
  );
}

/** The new credential must pass GetOwaUserConfiguration before it replaces the previous one. */
async function validateAndSave(paths: AuthPaths, credential: Credential, fetchImpl: Fetch) {
  const mailbox = await discover(fetchImpl, credential);
  saveCredential(paths.credentialsPath, {
    token: credential.token,
    expiresAt: credential.expiresAt,
    userId: credential.userId,
    tenantId: credential.tenantId,
    serviceOrigin: credential.serviceOrigin,
    anchorMailbox: credential.anchorMailbox ?? mailbox.userEmail,
    userEmail: mailbox.userEmail,
    userName: mailbox.displayName,
    timeZone: mailbox.timeZone,
  });
  return {
    authenticated: true,
    verified: true,
    expiresAt: credential.expiresAt,
    capabilities: CAPABILITIES,
  };
}

export const sleep = (ms: number) => setTimeout(ms);
