import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PERMISSIONS, restriction } from "../src/permissions.js";

describe("migration permissions", () => {
  it("keeps repository permissions aligned with the installed rules", () => {
    const settings = JSON.parse(
      readFileSync(new URL("../../../.claude/settings.json", import.meta.url), "utf8"),
    );
    for (const kind of ["allow", "ask", "deny"] as const) {
      expect(settings.permissions[kind]).toHaveLength(PERMISSIONS[kind].length);
      expect(settings.permissions[kind]).toEqual(expect.arrayContaining([...PERMISSIONS[kind]]));
    }
  });
  it("has no runtime dependency beyond core", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(Object.keys(pkg.dependencies)).toEqual(["@clerkhand/core"]);
  });
  it("reads commands the way the Claude Bash rules do, for the pi guard", () => {
    expect(restriction("clerkhand-teams read 19:abc --json")).toBeUndefined();
    expect(restriction("clerkhand-teams send 19:abc --confirm")).toBe("ask");
    expect(restriction("clerkhand-teams send")).toBe("ask");
    expect(restriction("clerkhand-teams sender")).toBeUndefined();
    expect(restriction("clerkhand-teams delete 1")).toBe("deny");
    expect(restriction("cd x && npx agent-browser open about:blank")).toBe("deny");
    expect(restriction("node tools/node_modules/agent-browser/bin.js")).toBe("deny");
    expect(restriction("echo hi | clerkhand-teams send 19:abc")).toBe("ask");
  });
});
