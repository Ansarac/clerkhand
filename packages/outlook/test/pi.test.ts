import type { GuardContext } from "@clerkhand/core";
import { describe, expect, it } from "vitest";
import clerkhandGuard, { guard } from "../src/pi.js";

function ui(answer: boolean): GuardContext {
  return {
    // biome-ignore lint/style/useNamingConvention: pi's name.
    hasUI: true,
    ui: { confirm: () => Promise.resolve(answer) },
  };
}

describe("outlook pi guard", () => {
  it("allows reads, asks on triage/attachments, and blocks forbidden writes", async () => {
    const yes = ui(true);
    const no = ui(false);
    expect(
      await guard({ toolName: "bash", input: { command: "clerkhand-outlook folders" } }, no),
    ).toBeUndefined();
    expect(
      await guard({ toolName: "bash", input: { command: "clerkhand-outlook archive m1" } }, yes),
    ).toBeUndefined();
    expect(
      await guard({ toolName: "bash", input: { command: "clerkhand-outlook archive m1" } }, no),
    ).toMatchObject({ block: true });
    expect(
      await guard({ toolName: "bash", input: { command: "clerkhand-outlook rules" } }, yes),
    ).toMatchObject({ block: true });
    expect(
      await guard(
        { toolName: "interactive_shell", input: { input: "clerkhand-outlook delete 1" } },
        yes,
      ),
    ).toMatchObject({ block: true });
  });

  it("protects both outlook-auth and teams-auth profiles from direct browser tools", async () => {
    const ctx = ui(true);
    for (const dir of ["outlook-auth", "teams-auth"]) {
      const profile = `C:\\Users\\u\\AppData\\Local\\clerkhand\\${dir}\\profile`;
      expect(
        await guard({ toolName: "agent_browser", input: { args: ["--profile", profile] } }, ctx),
      ).toMatchObject({ block: true });
    }
    expect(
      await guard({ toolName: "agent_browser", input: { args: ["open", "https://x"] } }, ctx),
    ).toBeUndefined();
  });

  it("registers itself on tool_call", () => {
    const events: string[] = [];
    clerkhandGuard({ on: (event) => events.push(event) });
    expect(events).toEqual(["tool_call"]);
  });
});
