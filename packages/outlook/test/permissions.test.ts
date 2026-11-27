import { readFileSync } from "node:fs";
import { restriction } from "@clerkhand/core";
import { describe, expect, it } from "vitest";
import { BIN, PERMISSIONS } from "../src/permissions.js";

describe("outlook permissions", () => {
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

  it("allows reads/draft, asks on triage/attachments, and denies forbidden writes and agent-browser", () => {
    expect(restriction("clerkhand-outlook messages --unread", PERMISSIONS)).toBeUndefined();
    expect(restriction("clerkhand-outlook draft --to self", PERMISSIONS)).toBeUndefined();
    expect(restriction("clerkhand-outlook mark m1 --read", PERMISSIONS)).toBe("ask");
    expect(restriction("clerkhand-outlook archive m1", PERMISSIONS)).toBe("ask");
    expect(restriction("clerkhand-outlook attachments m1 --save-dir ./out", PERMISSIONS)).toBe(
      "ask",
    );
    expect(restriction("clerkhand-outlook delete 1", PERMISSIONS)).toBe("deny");
    expect(restriction("clerkhand-outlook rules", PERMISSIONS)).toBe("deny");
    expect(restriction("npx agent-browser open about:blank", PERMISSIONS)).toBe("deny");
  });
});
