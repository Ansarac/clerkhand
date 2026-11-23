import { existsSync, rmSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { interval } from "../src/commands/wait.js";
import { main } from "../src/main.js";
import { context, NOW, teamsService, USER_ID } from "./helpers.js";

const CHAT = "19:synthetic@thread.v2";
const PATH = `/v1/users/ME/conversations/${encodeURIComponent(CHAT)}/messages`;
const ME = `https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:${USER_ID}`;
const THEM = "https://emea.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8:orgid:synthetic-them";
const MINUTE = 60_000;
/** Fixture IDs like "100" are send times decades before NOW, so those chats are cold. */
const COLD = 5 * MINUTE;
const HOT = 15_000;

function message(id: string | number, from = THEM) {
  return {
    id: String(id),
    version: String(id),
    messagetype: "Text",
    content: `m${id}`,
    from,
    imdisplayname: from === ME ? "Synthetic Me" : "Synthetic Them",
  };
}
const status = (code: number) => () => new Response(null, { status: code });

type Batch = (() => Response) | ReturnType<typeof message>[];
/** Each poll answers with the next batch (newest first); the last batch repeats. */
function chatWith(batches: Batch[]) {
  const { ctx, calls } = context({ credential: true });
  let polls = 0;
  ctx.fetch = teamsService({
    [PATH]: () => {
      const batch = batches[Math.min(polls, batches.length - 1)] ?? [];
      polls += 1;
      return typeof batch === "function" ? batch() : { messages: batch };
    },
  }).fetch;
  return { ctx, calls, polls: () => polls };
}

async function run(argv: string[], ctx: ReturnType<typeof context>["ctx"]) {
  let output = "";
  const stdout = (value: string) => {
    output = value;
  };
  const code = await main(argv, { stdout }, ctx);
  return { code, body: JSON.parse(output) };
}
const texts = (body: { data: { messages: { text: string }[] } }) =>
  body.data.messages.map((m) => m.text);

describe("wait", () => {
  it("returns only others' messages sent after waiting starts, with the newest as after", async () => {
    const { ctx, polls } = chatWith([
      [message(100)],
      [message(200, ME), message(100)],
      [message(400), message(300), message(200, ME), message(100)],
    ]);
    const { code, body } = await run(["wait", CHAT], ctx);
    expect(code).toBe(0);
    expect(texts(body)).toEqual(["m300", "m400"]);
    expect(body.data).toMatchObject({ chatId: CHAT, after: "400", truncated: false });
    expect(polls()).toBe(3);
    expect(ctx.now() - NOW).toBe(2 * COLD);
  });
  it("returns at once for messages already after --after", async () => {
    const { ctx } = chatWith([[message(300), message(200, ME), message(100)]]);
    const { body } = await run(["wait", CHAT, "--after", "200"], ctx);
    expect(texts(body)).toEqual(["m300"]);
    expect(ctx.now()).toBe(NOW);
  });
  it("keeps waiting when --after is newer than every message", async () => {
    const { ctx, polls } = chatWith([[message(300)], [message(500), message(300)]]);
    const { body } = await run(["wait", CHAT, "--after", "400"], ctx);
    expect(texts(body)).toEqual(["m500"]);
    expect(polls()).toBe(2);
  });
  it("waits in an empty chat until the first message", async () => {
    const { ctx } = chatWith([[], [message(100)]]);
    expect(texts((await run(["wait", CHAT], ctx)).body)).toEqual(["m100"]);
  });
  it("marks the result truncated when more replies arrived than one window holds", async () => {
    const many = Array.from({ length: 51 }, (_, i) => message(1000 - i));
    const { ctx } = chatWith([[message(100)], many]);
    const { body } = await run(["wait", CHAT], ctx);
    expect(body.data.messages).toHaveLength(50);
    expect(body.data).toMatchObject({ after: "1000", truncated: true });
  });
  it("times out with the position to resume from", async () => {
    const { ctx, polls } = chatWith([[message(100)]]);
    const { code, body } = await run(["wait", CHAT, "--timeout", "3"], ctx);
    expect(code).toBe(1);
    expect(body.error).toMatchObject({ code: "wait_timeout", details: { after: "100" } });
    expect(polls()).toBe(2);
    expect(ctx.now() - NOW).toBe(3 * MINUTE);
  });
  it("polls an active chat every 15 seconds", async () => {
    const recent = NOW - MINUTE;
    const reply = NOW + MINUTE / 2;
    const { ctx } = chatWith([[message(recent, ME)], [message(recent, ME)], [message(reply)]]);
    expect(texts((await run(["wait", CHAT], ctx)).body)).toEqual([`m${reply}`]);
    expect(ctx.now() - NOW).toBe(2 * HOT);
  });
  it("slows down as the chat goes quiet", () => {
    expect(interval(0)).toBe(HOT);
    expect(interval(5 * MINUTE - 1)).toBe(HOT);
    expect(interval(5 * MINUTE)).toBe(MINUTE);
    expect(interval(30 * MINUTE - 1)).toBe(MINUTE);
    expect(interval(30 * MINUTE)).toBe(COLD);
  });
  it("backs off on service errors up to 15 minutes and recovers", async () => {
    const { ctx } = chatWith([
      [message(100)],
      status(503),
      status(429),
      status(503),
      [message(200), message(100)],
    ]);
    expect(texts((await run(["wait", CHAT], ctx)).body)).toEqual(["m200"]);
    expect(ctx.now() - NOW).toBe(COLD + (10 + 15 + 15) * MINUTE);
  });
  it("still counts messages from others sent while the first polls failed", async () => {
    const reply = NOW + MINUTE / 2;
    const { ctx } = chatWith([status(503), [message(reply), message(100)]]);
    const { body } = await run(["wait", CHAT], ctx);
    expect(texts(body)).toEqual([`m${reply}`]);
    expect(ctx.now() - NOW).toBe(2 * MINUTE);
  });
  it("reports a persistent service error instead of a timeout", async () => {
    const { ctx } = chatWith([status(503)]);
    const { body } = await run(["wait", CHAT, "--timeout", "5"], ctx);
    expect(body.error).toMatchObject({ code: "teams_error", details: { status: 503 } });
  });
  it.each([
    ["a missing chat", 404, "chat_not_found"],
    ["a forbidden request", 403, "teams_error"],
  ])("ends at once on %s", async (_, code, error) => {
    const { ctx, polls } = chatWith([status(code)]);
    expect((await run(["wait", CHAT], ctx)).body.error.code).toBe(error);
    expect(polls()).toBe(1);
  });
  it("refreshes once after a rejected credential and keeps waiting", async () => {
    const { ctx, calls } = chatWith([[message(100)], status(401), [message(200), message(100)]]);
    expect(texts((await run(["wait", CHAT], ctx)).body)).toEqual(["m200"]);
    expect(calls.filter((args) => args[0] === "open" && args[1] === "about:blank")).toHaveLength(1);
  });
  it("retries while another command holds the lock and releases it between polls", async () => {
    const { ctx, polls } = chatWith([[message(100)], [message(200), message(100)]]);
    writeFileSync(ctx.paths.lockPath, "synthetic");
    const { sleep } = ctx;
    const lockedWhileSleeping: boolean[] = [];
    ctx.sleep = (ms) => {
      lockedWhileSleeping.push(existsSync(ctx.paths.lockPath));
      rmSync(ctx.paths.lockPath, { force: true });
      return sleep(ms);
    };
    expect(texts((await run(["wait", CHAT], ctx)).body)).toEqual(["m200"]);
    expect(lockedWhileSleeping).toEqual([true, false]);
    expect(polls()).toBe(2);
    // Busy is not a service error, so it does not back off.
    expect(ctx.now() - NOW).toBe(MINUTE + COLD);
  });
  it.each([
    ["self", ["self"]],
    ["a display name", ["Synthetic Them"]],
    ["a control character", ["19:a\u0007b@thread.v2"]],
    ["two chats", [CHAT, CHAT]],
    ["no chat", []],
    ["a zero timeout", [CHAT, "--timeout", "0"]],
    ["a timeout over a day", [CHAT, "--timeout", "1441"]],
    ["a fractional timeout", [CHAT, "--timeout", "1.5"]],
    ["a negative after", [CHAT, "--after", "-1"]],
    ["a non-numeric after", [CHAT, "--after", "x"]],
  ])("refuses %s before any request", async (_, args) => {
    const { ctx, polls } = chatWith([[]]);
    expect((await run(["wait", ...args], ctx)).body.error.code).toBe("usage");
    expect(polls()).toBe(0);
  });
});
