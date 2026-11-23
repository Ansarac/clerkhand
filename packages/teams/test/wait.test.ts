import { describe, expect, it } from "vitest";
import { interval } from "../src/commands/wait.js";
import { main } from "../src/main.js";
import { context, NOW, teamsService, USER_ID } from "./helpers.js";

const CHAT = "19:synthetic@thread.v2";
const PATH = `/v1/users/ME/conversations/${encodeURIComponent(CHAT)}/messages`;
const ME = `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:${USER_ID}`;
const THEM = "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:synthetic-them";
const MINUTE = 60_000;

function message(id: string, from: string) {
  return {
    id,
    version: id,
    messagetype: "Text",
    content: `m${id}`,
    from,
    imdisplayname: from === ME ? "Synthetic Me" : "Synthetic Them",
  };
}

/** Each poll returns the next batch (newest first); the last batch repeats. */
function setup(batches: (Response | ReturnType<typeof message>[])[]) {
  const { ctx } = context({ credential: true });
  let polls = 0;
  ctx.fetch = teamsService({
    [PATH]: () => {
      const batch = batches[Math.min(polls, batches.length - 1)];
      polls += 1;
      return batch instanceof Response ? batch : { messages: batch };
    },
  }).fetch;
  return { ctx, polls: () => polls };
}

async function run(argv: string[], ctx: ReturnType<typeof context>["ctx"]) {
  let output = "";
  const stdout = (value: string) => {
    output = value;
  };
  const code = await main(argv, { stdout }, ctx);
  return { code, body: JSON.parse(output) };
}

describe("wait", () => {
  it("returns only messages from others that arrive after waiting starts", async () => {
    const { ctx, polls } = setup([
      [message("100", THEM)],
      [message("200", ME), message("100", THEM)],
      [message("400", THEM), message("300", THEM), message("200", ME), message("100", THEM)],
    ]);
    const { code, body } = await run(["wait", CHAT], ctx);
    expect(code).toBe(0);
    expect(body.data).toMatchObject({ chatId: CHAT, after: "100", truncated: false });
    expect(body.data.messages.map((m: { text: string }) => m.text)).toEqual(["m300", "m400"]);
    expect(polls()).toBe(3);
    // Message IDs are send times; these are decades old, so the chat is cold.
    expect(ctx.now() - NOW).toBe(2 * 5 * MINUTE);
  });
  it("returns at once for messages already after --after", async () => {
    const { ctx } = setup([[message("300", THEM), message("200", ME), message("100", THEM)]]);
    const { body } = await run(["wait", CHAT, "--after", "200"], ctx);
    expect(body.data.messages.map((m: { text: string }) => m.text)).toEqual(["m300"]);
    expect(ctx.now()).toBe(NOW);
  });
  it("times out with the position to resume from", async () => {
    const { ctx, polls } = setup([[message("100", THEM)]]);
    const { code, body } = await run(["wait", CHAT, "--timeout", "3"], ctx);
    expect(code).toBe(1);
    expect(body.error).toMatchObject({ code: "wait_timeout", details: { after: "100" } });
    expect(polls()).toBe(2);
    expect(ctx.now() - NOW).toBe(3 * MINUTE);
  });
  it("backs off on Teams errors and recovers", async () => {
    const failing = () => new Response(null, { status: 503 });
    const { ctx } = setup([
      [message("100", THEM)],
      failing(),
      failing(),
      [message("200", THEM), message("100", THEM)],
    ]);
    const { body } = await run(["wait", CHAT], ctx);
    expect(body.data.messages.map((m: { text: string }) => m.text)).toEqual(["m200"]);
    expect(ctx.now() - NOW).toBe((5 + 10 + 15) * MINUTE);
  });
  it("polls an active chat every 15 seconds", async () => {
    const recent = String(NOW - MINUTE);
    const reply = String(NOW + MINUTE / 2);
    const { ctx } = setup([[message(recent, ME)], [message(recent, ME)], [message(reply, THEM)]]);
    const { body } = await run(["wait", CHAT], ctx);
    expect(body.data.messages.map((m: { text: string }) => m.text)).toEqual([`m${reply}`]);
    expect(ctx.now() - NOW).toBe(2 * 15_000);
  });
  it("slows down as the chat goes quiet", () => {
    expect(interval(0)).toBe(15_000);
    expect(interval(5 * MINUTE - 1)).toBe(15_000);
    expect(interval(5 * MINUTE)).toBe(MINUTE);
    expect(interval(30 * MINUTE - 1)).toBe(MINUTE);
    expect(interval(30 * MINUTE)).toBe(5 * MINUTE);
  });
  it("reports a persistent Teams error instead of a timeout", async () => {
    const { ctx } = setup([new Response(null, { status: 503 })]);
    const { body } = await run(["wait", CHAT, "--timeout", "5"], ctx);
    expect(body.error.code).toBe("teams_error");
  });
  it("ends at once on errors that waiting cannot fix", async () => {
    const { ctx, polls } = setup([new Response(null, { status: 404 })]);
    expect((await run(["wait", CHAT], ctx)).body.error.code).toBe("chat_not_found");
    expect(polls()).toBe(1);
  });
  it("refuses self, display names and bad options before any request", async () => {
    const { ctx, polls } = setup([[]]);
    for (const argv of [
      ["wait", "self"],
      ["wait", "Synthetic Them"],
      ["wait", CHAT, "--timeout", "0"],
      ["wait", CHAT, "--timeout", "1441"],
      ["wait", CHAT, "--after", "x"],
      ["wait"],
    ]) {
      expect((await run(argv, ctx)).body.error.code).toBe("usage");
    }
    expect(polls()).toBe(0);
  });
});
