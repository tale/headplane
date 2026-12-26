// Headscale 0.28+ appends asterisks to listed prefixes (e.g. `hskey-api-...-***`
// for modern keys and `<7 chars>***` for legacy keys kept after upgrading).
// It also parses modern credentials by cutting on `hskey-api-` rather than
// requiring it at index 0.
export function apiKeyMatchesPrefix(apiKey: string, prefix: string): boolean {
  const stripped = prefix.replaceAll("*", "");
  if (stripped.length === 0) {
    return false;
  }

  const key = apiKey.trim();
  if (stripped.startsWith("hskey-api-")) {
    const marker = key.indexOf("hskey-api-");
    return marker !== -1 && key.slice(marker).startsWith(stripped);
  }

  return key.startsWith(stripped);
}

// Headscale 0.28+ serializes migrated legacy keys as `<prefix>***`, but
// ParseAPIKeyPrefix leaves non-`hskey-api-` strings intact, so expire/delete
// miss the stored `<prefix>` unless the trailing mask is removed.
export function normalizeApiKeyPrefixForMutation(prefix: string): string {
  if (!prefix.startsWith("hskey-api-") && prefix.endsWith("***")) {
    return prefix.slice(0, -3);
  }

  return prefix;
}
