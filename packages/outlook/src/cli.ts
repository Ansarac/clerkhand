#!/usr/bin/env node
import { homedir } from "node:os";
import process from "node:process";
import { createDriver, findEdge, profileBusy } from "@clerkhand/core";
import { sleep } from "./auth.js";
import { main } from "./main.js";
import { openFile } from "./open.js";
import { authPaths } from "./storage.js";

const paths = authPaths();
process.exitCode = await main(
  process.argv.slice(2),
  { stdout: (text) => process.stdout.write(`${text}\n`) },
  {
    paths,
    home: homedir(),
    cwd: process.cwd(),
    now: Date.now,
    sleep,
    profileBusy,
    fetch,
    openFile,
    driver: (headed) =>
      createDriver({
        ...paths,
        executablePath: findEdge(),
        allowedActions: [
          "navigate",
          "reload",
          "requests",
          "request_detail",
          "evaluate",
          "wait",
          "close",
        ],
        headed,
      }),
  },
);
