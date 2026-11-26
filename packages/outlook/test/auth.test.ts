import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import process from "node:process";
import { ClerkhandError, protectDirectory, runProcess, withLock } from "@clerkhand/core";
import { describe, expect, it } from "vitest";
import { credentialFromDetail, isServiceRequest, refreshCredential } from "../src/auth.js";
import { main } from "../src/main.js";
import { loadCredential, needsRefresh, saveCredential } from "../src/storage.js";
import {
  ANCHOR,
  context,
  detail,
  NOW,
  outlookService,
  SERVICE_ORIGIN,
  TENANT_ID,
  token,
} from "./helpers.js";

const options = { headed: false, waitSeconds: 2 };
const stored = () => ({
  token: token(),
  expiresAt: "2030-01-01T01:00:00.000Z",
  userId: "11111111-1111-1111-1111-111111111111",
  tenantId: TENANT_ID,
  serviceOrigin: SERVICE_ORIGIN,
  anchorMailbox: ANCHOR,
  userEmail: "synthetic.user@example.test",
  userName: "Synthetic User",
  timeZone: "UTC",
});

describe("credential validation", () => {
  it("extracts valid Outlook Bearer credentials and routing metadata from service.svc requests", () => {
    const parsed = credentialFromDetail(detail(), NOW);
    expect(parsed).toMatchObject({
      expiresAt: "2030-01-01T01:00:00.000Z",
      tenantId: TENANT_ID,
      serviceOrigin: SERVICE_ORIGIN,
      anchorMailbox: ANCHOR,
    });
    expect(
      credentialFromDetail(
        detail(
          token({ aud: "00000002-0000-0ff1-ce00-000000000000" }),
          "https://outlook.office.com",
        ),
        NOW,
      ).serviceOrigin,
    ).toBe("https://outlook.office.com");
  });

  it("rejects Graph tokens, non-200 requests, foreign origins and near-expiry tokens", () => {
    expect(() =>
      credentialFromDetail(detail(token({ aud: "https://graph.microsoft.com" })), NOW),
    ).toThrow(expect.objectContaining({ code: "invalid_credential" }));
    expect(isServiceRequest(detail(token(), SERVICE_ORIGIN, 401))).toBe(false);
    expect(() => credentialFromDetail(detail(token(), "https://example.test"), NOW)).toThrow(
      expect.objectContaining({ code: "auth_response_invalid" }),
    );
    expect(() => credentialFromDetail({ ...detail(), headers: {} }, NOW)).toThrow(
      expect.objectContaining({ code: "auth_identity_unavailable" }),
    );
    expect(() => credentialFromDetail(detail(token({}, NOW / 1000 + 300)), NOW)).toThrow(
      expect.objectContaining({ code: "invalid_credential" }),
    );
  });

  it("refreshes missing and near-expiry credentials while retaining fresh ones", () => {
    const credential = credentialFromDetail(detail(), NOW);
    expect(needsRefresh(undefined, NOW)).toBe(true);
    expect(needsRefresh(credential, NOW)).toBe(false);
    expect(needsRefresh(credential, NOW + 55 * 60 * 1000)).toBe(true);
  });
});

describe("authentication transaction", () => {
  it("verifies with GetOwaUserConfiguration before saving credentials", async () => {
    const { ctx, calls } = context();
    await withLock(ctx.paths, () => refreshCredential(ctx.paths, options, ctx));
    expect(loadCredential(ctx.paths.credentialsPath)).toMatchObject({
      userEmail: "synthetic.user@example.test",
      userName: "Synthetic User",
      serviceOrigin: SERVICE_ORIGIN,
    });
    expect(calls.at(-1)).toEqual(["close"]);
    expect(existsSync(ctx.paths.lockPath)).toBe(false);
  });

  it("invalidates near-expiry MSAL access tokens and reloads once to acquire a fresh token", async () => {
    let reloaded = false;
    const nearExpired = detail(token({}, NOW / 1000 + 120));
    const fresh = detail(token({}, NOW / 1000 + 3600));
    const { ctx, driver, calls } = context({ detail: nearExpired });
    const baseRun = driver.run;
    driver.evaluate = () => Promise.resolve({ invalidated: true }) as never;
    driver.run = (args) => {
      if (args[0] === "reload") {
        calls.push([...args]);
        reloaded = true;
        return Promise.resolve({});
      }
      if (reloaded && args[0] === "network") {
        calls.push([...args]);
        return Promise.resolve(args[1] === "request" ? fresh : { requests: [fresh] });
      }
      return baseRun(args);
    };
    await withLock(ctx.paths, () => refreshCredential(ctx.paths, options, ctx));
    expect(calls.filter((args) => args[0] === "reload")).toHaveLength(1);
    expect(loadCredential(ctx.paths.credentialsPath)?.expiresAt).toBe("2030-01-01T01:00:00.000Z");
  });

  it("keeps the previous file byte-for-byte when online verification fails", async () => {
    const { ctx, calls } = context({ credential: true });
    const before = readFileSync(ctx.paths.credentialsPath, "utf8");
    ctx.fetch = outlookService({
      GetOwaUserConfiguration: () => new Response(null, { status: 401 }),
    }).fetch;
    await expect(
      withLock(ctx.paths, () => refreshCredential(ctx.paths, options, ctx)),
    ).rejects.toMatchObject({ code: "authentication_failed" });
    expect(readFileSync(ctx.paths.credentialsPath, "utf8")).toBe(before);
    expect(calls.at(-1)).toEqual(["close"]);
  });

  it("rejects an account or tenant switch without replacing credentials", async () => {
    const { ctx } = context({
      credential: true,
      detail: detail(token({ oid: "99999999-9999-9999-9999-999999999999" })),
    });
    const before = readFileSync(ctx.paths.credentialsPath, "utf8");
    await expect(
      withLock(ctx.paths, () => refreshCredential(ctx.paths, options, ctx)),
    ).rejects.toMatchObject({ code: "auth_identity_changed" });
    expect(readFileSync(ctx.paths.credentialsPath, "utf8")).toBe(before);
  });

  it("does not create or close a browser when the profile is occupied", async () => {
    const { ctx, calls } = context();
    ctx.profileBusy = () => Promise.resolve(true);
    await expect(
      withLock(ctx.paths, () => refreshCredential(ctx.paths, options, ctx)),
    ).rejects.toMatchObject({ code: "profile_busy" });
    expect(calls).toEqual([]);
  });

  it("does not expose tokens or raw browser diagnostics in CLI output", async () => {
    const { ctx, driver } = context();
    const secret = token();
    driver.run = () => Promise.reject(new ClerkhandError("browser_error", `Secret ${secret}`));
    let output = "";
    await main(
      ["auth", "refresh", "--wait", "1"],
      {
        stdout: (value) => {
          output = value;
        },
      },
      ctx,
    );
    expect(output).not.toContain(secret);
    expect(JSON.parse(output).error.code).toBe("auth_browser_error");
  });
});

describe("protected storage", () => {
  it("sets a current-user-only Windows ACL before secret files are written", {
    skip: process.platform !== "win32",
  }, async () => {
    const { ctx } = context();
    await protectDirectory(ctx.paths.root);
    saveCredential(ctx.paths.credentialsPath, stored());
    const result = await runProcess(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$taskSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $taskAcl = Get-Acl -LiteralPath $env:CLERKHAND_TEST_ACL; @{ userOnly = @($taskAcl.Access | Where-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $taskSid }).Count -eq 0; ruleCount = @($taskAcl.Access).Count } | ConvertTo-Json -Compress",
      ],
      { ...process.env, CLERKHAND_TEST_ACL: ctx.paths.credentialsPath },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ userOnly: true, ruleCount: 1 });
  });

  it("rejects tampered service origins and malformed files without overwriting them", () => {
    const { ctx } = context({ credential: true });
    writeFileSync(
      ctx.paths.credentialsPath,
      JSON.stringify({ schema: 1, ...stored(), serviceOrigin: "https://example.test" }),
    );
    expect(() => loadCredential(ctx.paths.credentialsPath)).toThrow(
      expect.objectContaining({ code: "credential_file_invalid" }),
    );
  });

  it("cleans up a failed atomic replacement", async () => {
    const { ctx } = context();
    await protectDirectory(ctx.paths.root);
    expect(() => saveCredential(ctx.paths.root, stored())).toThrow(
      expect.objectContaining({ code: "credential_write_failed" }),
    );
    expect(readdirSync(ctx.paths.root).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("writes private Unix modes", { skip: process.platform === "win32" }, async () => {
    const { ctx } = context();
    await protectDirectory(ctx.paths.root);
    saveCredential(ctx.paths.credentialsPath, stored());
    expect(statSync(ctx.paths.root).mode % 0o1000).toBe(0o700);
    expect(statSync(ctx.paths.credentialsPath).mode % 0o1000).toBe(0o600);
  });
});
