import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { ClerkhandError } from "./output.js";
import { type ToolPaths, toolPaths } from "./paths.js";
import { runProcess } from "./process.js";

export const REFRESH_BUFFER_MS = 300_000;
const SESSION_HASH_LENGTH = 12;
const JWT_PARTS = 3;
const PRIVATE_DIRECTORY = 0o700;
const PRIVATE_FILE = 0o600;

export interface ManagedAuthPaths extends ToolPaths {
  credentialsPath: string;
  lockPath: string;
  session: string;
}

export function authToolPaths(tool: string): ManagedAuthPaths {
  const paths = toolPaths(tool);
  return {
    ...paths,
    credentialsPath: join(paths.root, "credentials.json"),
    lockPath: join(paths.root, "operation.lock"),
    session: `clerkhand-${tool}-${createHash("sha256").update(paths.root).digest("hex").slice(0, SESSION_HASH_LENGTH)}`,
  };
}

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function jwtClaims(token: string): Record<string, unknown> {
  try {
    const parts = token.split(".");
    if (parts.length !== JWT_PARTS || !parts[1]) {
      return {};
    }
    return record(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  } catch {
    return {};
  }
}

/**
 * Secure directories before writing secrets, including Windows where mode bits are ignored.
 * The Windows ACL is set when the directory is created, not on every read.
 */
export async function protectDirectory(path: string): Promise<void> {
  const created = mkdirSync(path, { recursive: true, mode: PRIVATE_DIRECTORY });
  if (lstatSync(path).isSymbolicLink()) {
    throw new ClerkhandError(
      "unsafe_data_path",
      "Managed data directory must not be a symbolic link.",
    );
  }
  if (process.platform !== "win32") {
    chmodSync(path, PRIVATE_DIRECTORY);
    return;
  }
  if (created === undefined) {
    return;
  }
  const acl = await runProcess(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference = 'Stop'; $taskSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User; $taskAcl = [System.Security.AccessControl.DirectorySecurity]::new(); $taskAcl.SetAccessRuleProtection($true, $false); $taskRule = [System.Security.AccessControl.FileSystemAccessRule]::new($taskSid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'); $taskAcl.AddAccessRule($taskRule); ([System.IO.DirectoryInfo]::new($env:CLERKHAND_PRIVATE_DIRECTORY)).SetAccessControl($taskAcl)",
    ],
    {
      // biome-ignore lint/style/noProcessEnv: path passed as data, never interpolated into a shell command.
      ...process.env,
      CLERKHAND_PRIVATE_DIRECTORY: path,
    },
  );
  if (acl.code !== 0) {
    throw new ClerkhandError(
      "credential_permissions",
      "Cannot restrict the managed directory's Windows ACL.",
    );
  }
}

/** Windows Chromium does not expose a portable SingletonLock: inspect process arguments privately. */
export async function profileBusy(profileDir: string): Promise<boolean> {
  if (lstatSync(join(profileDir, "SingletonLock"), { throwIfNoEntry: false })) {
    return true;
  }
  if (process.platform !== "win32") {
    return false;
  }
  const result = await runProcess(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$taskProcesses = Get-CimInstance Win32_Process -ErrorAction Stop; [bool]($taskProcesses | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:CLERKHAND_AUTH_PROFILE) })",
    ],
    {
      // biome-ignore lint/style/noProcessEnv: the path is passed as data, never embedded in PowerShell code.
      ...process.env,
      CLERKHAND_AUTH_PROFILE: profileDir,
    },
  );
  if (result.code !== 0) {
    throw new ClerkhandError(
      "profile_check_failed",
      "Cannot check authentication profile ownership.",
    );
  }
  return result.stdout.trim().toLowerCase() === "true";
}

/** Exclusive ownership covers refresh and reads, so credentials cannot change mid-command. */
export async function withLock<T>(
  paths: { root: string; lockPath: string },
  action: () => Promise<T>,
): Promise<T> {
  await protectDirectory(paths.root);
  let descriptor: number;
  try {
    descriptor = openSync(paths.lockPath, "wx", PRIVATE_FILE);
  } catch {
    // biome-ignore lint/style/useErrorCause: lock errors are intentionally reduced to an ownership status.
    throw new ClerkhandError(
      "profile_busy",
      "Another clerkhand operation holds the lock. Do not take over its browser; remove a stale lock only after its process has exited.",
    );
  }
  try {
    writeFileSync(descriptor, String(process.pid));
    return await action();
  } finally {
    closeSync(descriptor);
    rmSync(paths.lockPath);
  }
}

/** Reads a private JSON file, refusing symbolic links and suppressing parser details. */
export function readSecretJson(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    if (lstatSync(path).isSymbolicLink()) {
      throw new Error("link");
    }
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    // biome-ignore lint/style/useErrorCause: parser errors may embed the secret file contents.
    throw new ClerkhandError(
      "credential_file_invalid",
      "Managed credential file is invalid; nothing was replaced.",
    );
  }
}

/** Atomic same-directory rename; failed writes leave the previous credential untouched. */
export function writeSecretJson(path: string, data: Record<string, unknown>): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(data), {
      flag: "wx",
      mode: PRIVATE_FILE,
    });
    renameSync(temporary, path);
  } catch {
    // biome-ignore lint/style/useErrorCause: never expose filesystem diagnostics from credential writes.
    throw new ClerkhandError(
      "credential_write_failed",
      "Cannot atomically replace the managed credential file.",
    );
  } finally {
    rmSync(temporary, { force: true });
  }
}
