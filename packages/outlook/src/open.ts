import { spawn } from "node:child_process";
import process from "node:process";
import { ClerkhandError } from "@clerkhand/core";

const OPENERS: Partial<Record<NodeJS.Platform, string>> = {
  win32: "explorer.exe",
  darwin: "open",
  linux: "xdg-open",
};

/** Hands a saved file to the desktop's default handler without a shell; does not wait for it. */
export function openFile(path: string): Promise<void> {
  const program = OPENERS[process.platform];
  if (!program) {
    return Promise.reject(
      new ClerkhandError("open_failed", "Opening files is not supported on this platform."),
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn(program, [path], { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", () =>
      reject(new ClerkhandError("open_failed", "Cannot start the default file handler.")),
    );
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
