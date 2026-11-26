import { beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateAccessTokens } from "../src/auth-cache.js";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("invalidateAccessTokens", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("removes only MSAL AccessToken entries on trusted Outlook hosts and keeps RefreshTokens", () => {
    const local = memoryStorage({
      "msal.at": JSON.stringify({ credentialType: "AccessToken", secret: "synthetic-at" }),
      "msal.rt": JSON.stringify({ credentialType: "RefreshToken", secret: "synthetic-rt" }),
      "msal.id": JSON.stringify({ credentialType: "IdToken", secret: "synthetic-id" }),
      plain: "not-json",
    });
    const session = memoryStorage();
    vi.stubGlobal("location", { protocol: "https:", hostname: "outlook.cloud.microsoft" });
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);

    expect(invalidateAccessTokens()).toEqual({ invalidated: true });
    expect(local.getItem("msal.at")).toBeNull();
    expect(local.getItem("msal.rt")).not.toBeNull();
    expect(local.getItem("msal.id")).not.toBeNull();
    expect(local.getItem("plain")).toBe("not-json");
  });

  it("refuses to touch storage outside trusted HTTPS Outlook hosts", () => {
    const local = memoryStorage({
      "msal.at": JSON.stringify({ credentialType: "AccessToken", secret: "synthetic-at" }),
    });
    vi.stubGlobal("location", { protocol: "https:", hostname: "example.test" });
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", memoryStorage());

    expect(invalidateAccessTokens()).toEqual({ invalidated: false });
    expect(local.getItem("msal.at")).not.toBeNull();
  });
});
