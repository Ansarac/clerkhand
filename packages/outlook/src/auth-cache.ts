/**
 * Runs in the owned Outlook profile; drops only cached MSAL AccessToken entries when Outlook sent
 * an about-to-expire token, leaving RefreshToken and SSO session state intact.
 */
export function invalidateAccessTokens(): { invalidated: boolean } {
  const hosts = ["outlook.cloud.microsoft", "outlook.office.com", "outlook.office365.com"];
  if (location.protocol !== "https:" || !hosts.includes(location.hostname)) {
    return { invalidated: false };
  }
  const isAccessToken = (raw: string | null): boolean => {
    try {
      const entry = JSON.parse(raw ?? "null") as {
        credentialType?: unknown;
        secret?: unknown;
      } | null;
      return (
        typeof entry?.credentialType === "string" &&
        entry.credentialType.toLowerCase() === "accesstoken" &&
        typeof entry.secret === "string"
      );
    } catch {
      return false;
    }
  };
  let invalidated = false;
  for (const store of [localStorage, sessionStorage]) {
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter(
      (key): key is string => key !== null && isAccessToken(store.getItem(key)),
    );
    for (const key of keys) {
      store.removeItem(key);
      invalidated = true;
    }
  }
  return { invalidated };
}
