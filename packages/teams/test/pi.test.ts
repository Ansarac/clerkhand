import type { GuardContext } from "@clerkhand/core";
import { describe, expect, it } from "vitest";
import clerkhandGuard, { guard } from "../src/pi.js";

function ui(answer: boolean) {
  const asked: string[] = [];
  const ctx: GuardContext = {
    // biome-ignore lint/style/useNamingConvention: pi's name.
    hasUI: true,
    ui: {
      confirm: (_title, message) => {
        asked.push(message);
        return Promise.resolve(answer);
      },
    },
  };
  return { ctx, asked };
}

describe("pi guard", () => {
  it("lets reads through without asking", async () => {
    const { ctx, asked } = ui(false);
    expect(
      await guard({ toolName: "bash", input: { command: "clerkhand-teams read self" } }, ctx),
    ).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("asks before every send and blocks unless approved", async () => {
    const command = "clerkhand-teams send self --text hi --confirm 0123456789ab";
    const yes = ui(true);
    expect(await guard({ toolName: "bg_run", input: { command } }, yes.ctx)).toBeUndefined();
    expect(yes.asked).toEqual([command]);
    expect(await guard({ toolName: "bash", input: { command } }, ui(false).ctx)).toMatchObject({
      block: true,
    });
    // biome-ignore lint/style/useNamingConvention: pi's name.
    const headless = { ...ui(true).ctx, hasUI: false };
    expect(await guard({ toolName: "bash", input: { command } }, headless)).toMatchObject({
      block: true,
    });
  });

  it("denies disabled writes and direct agent-browser commands", async () => {
    const { ctx } = ui(true);
    for (const command of [
      "clerkhand-teams delete 1",
      "cd x && npx agent-browser open about:blank",
    ]) {
      expect(await guard({ toolName: "bash", input: { command } }, ctx)).toMatchObject({
        block: true,
      });
    }
  });

  it("checks text typed or pasted into interactive_shell", async () => {
    const send = "clerkhand-teams send self --text hi --confirm 0123456789ab";
    const yes = ui(true);
    expect(
      await guard(
        { toolName: "interactive_shell", input: { sessionId: "s1", input: send, submit: true } },
        yes.ctx,
      ),
    ).toBeUndefined();
    expect(yes.asked).toEqual([send]);
    expect(
      await guard({ toolName: "interactive_shell", input: { inputPaste: send } }, ui(false).ctx),
    ).toMatchObject({ block: true });
    expect(
      await guard(
        { toolName: "interactive_shell", input: { input: "clerkhand-teams delete 1" } },
        ui(true).ctx,
      ),
    ).toMatchObject({ block: true });
  });

  it("keeps pi's browser tools away from clerkhand's profile only", async () => {
    const { ctx } = ui(true);
    const profile = String.raw`C:\Users\u\AppData\Local\clerkhand\teams-auth\profile`;
    expect(
      await guard({ toolName: "agent_browser", input: { args: ["--profile", profile] } }, ctx),
    ).toMatchObject({ block: true });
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
