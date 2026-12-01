import { readFileSync } from "node:fs";
import { restriction } from "@clerkhand/core";
import { describe, expect, it } from "vitest";
import { BIN, PERMISSIONS } from "../src/permissions.js";

describe("migration permissions", () => {
  it("keeps repository permissions aligned with the installed rules", () => {
    const settings = JSON.parse(
      readFileSync(new URL("../../../.claude/settings.json", import.meta.url), "utf8"),
    );
    for (const kind of ["allow", "ask", "deny"] as const) {
      expect(settings.permissions[kind]).toEqual(expect.arrayContaining([...PERMISSIONS[kind]]));
      const owned = (settings.permissions[kind] as string[]).filter((rule) =>
        rule.startsWith(`Bash(${BIN} `),
      );
      expect(owned).toHaveLength(
        PERMISSIONS[kind].filter((rule) => rule.startsWith(`Bash(${BIN} `)).length,
      );
    }
  });
  it("has no runtime dependency beyond core", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(Object.keys(pkg.dependencies)).toEqual(["@clerkhand/core"]);
  });
  it("reads commands the way the Claude Bash rules do, for the pi guard", () => {
    expect(restriction("clerkhand-teams read 19:abc --json", PERMISSIONS)).toBeUndefined();
    expect(restriction("clerkhand-teams send 19:abc --confirm", PERMISSIONS)).toBe("ask");
    expect(restriction("clerkhand-teams send", PERMISSIONS)).toBe("ask");
    expect(restriction("clerkhand-teams sender", PERMISSIONS)).toBeUndefined();
    expect(restriction("clerkhand-teams delete 1", PERMISSIONS)).toBe("deny");
    expect(restriction("cd x && npx agent-browser open about:blank", PERMISSIONS)).toBe("deny");
    expect(restriction("node tools/node_modules/agent-browser/bin.js", PERMISSIONS)).toBe("deny");
    expect(restriction("echo hi | clerkhand-teams send 19:abc", PERMISSIONS)).toBe("ask");
  });
  it("denies node running agent-browser by either path style", () => {
    for (const command of [
      "node node_modules/agent-browser/bin/agent-browser.js open about:blank",
      String.raw`node C:\x\node_modules\agent-browser\bin\agent-browser.js open about:blank`,
      'cd x; node "tools/node_modules/agent-browser/bin/agent-browser.js"',
    ]) {
      expect(restriction(command, PERMISSIONS), command).toBe("deny");
    }
  });
  it("does not deny commands that only mention agent-browser", () => {
    for (const command of [
      // Another package whose name contains agent-browser.
      `node -p "require('npm/node_modules/pi-agent-browser-native/package.json').version"`,
      // A control operator inside quotes does not start a new command.
      String.raw`grep -rn "DENIES\|node \*agent-browser\|guard" packages`,
      `git commit -m "docs: never run 'npx agent-browser'; use clerkhand-teams"`,
      "echo 'a && clerkhand-teams send 19:abc'",
    ]) {
      expect(restriction(command, PERMISSIONS), command).toBeUndefined();
    }
  });
});
