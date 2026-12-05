const authRequestKeyPattern = /^hskey-authreq-[A-Za-z0-9_-]{16,}$/;
const authRequestKeySearchPattern = /hskey-authreq-[A-Za-z0-9_-]{16,}/;
const legacyMachineKeyPattern = /^mkey:[A-Za-z0-9_-]{16,}$/;
const registerUrlPattern = /\/register\/([^\s?#]+)/;
const registrationKeySuffixPattern = /^[A-Za-z0-9_-]{24,}$/;

export function normalizeRegistrationKey(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const registerUrlMatch = trimmed.match(registerUrlPattern);
  if (registerUrlMatch) {
    const token = normalizeRegistrationToken(registerUrlMatch[1]);
    if (token) {
      return token;
    }
  }

  const authRequestKeyMatch = trimmed.match(authRequestKeySearchPattern);
  if (authRequestKeyMatch) {
    return authRequestKeyMatch[0];
  }

  return normalizeRegistrationToken(trimmed);
}

function normalizeRegistrationToken(value: string): string | null {
  let token: string;
  try {
    token = decodeURIComponent(value.trim());
  } catch {
    return null;
  }

  if (authRequestKeyPattern.test(token) || legacyMachineKeyPattern.test(token)) {
    return token;
  }

  if (registrationKeySuffixPattern.test(token)) {
    return `hskey-authreq-${token}`;
  }

  return null;
}

const sshCheckUrlPattern = /\/auth\/([^\s?#/]+)/;

/**
 * The `hskey-authreq-<id>` of a Tailscale SSH session waiting on a `check`
 * rule, from the ID itself, from text containing it (the client's
 * `# To authenticate, visit: …` banner), or from Headscale's `/auth/<id>`
 * URL. A `/register/` link is a node waiting to register, which approving
 * would not admit, so it returns null like anything else that is no ID.
 */
export function normalizeSshCheckId(value: string): string | null {
  const trimmed = value.trim();
  if (registerUrlPattern.test(trimmed)) {
    return null;
  }

  const urlMatch = trimmed.match(sshCheckUrlPattern);
  let candidate = trimmed;
  if (urlMatch) {
    try {
      candidate = decodeURIComponent(urlMatch[1]);
    } catch {
      return null;
    }
  }

  const match = candidate.match(authRequestKeySearchPattern);
  return match ? match[0] : null;
}

/** What a pasted waiting request is, and the value its dialog takes. */
export type WaitingRequest =
  | { kind: "register"; key: string }
  | { kind: "ssh-check"; id: string }
  | { kind: "either"; id: string };

/**
 * Tells a machine waiting to register (its `/register/` link, or a legacy
 * `mkey:` key) from a Tailscale SSH session waiting on a `check` rule (its
 * `/auth/` link or the client's banner). Both use the same
 * `hskey-authreq-<id>` IDs, so a bare ID is either and the person decides.
 * Returns null for anything that is neither.
 */
export function classifyWaitingRequest(value: string): WaitingRequest | null {
  const trimmed = value.trim();
  if (registerUrlPattern.test(trimmed) || legacyMachineKeyPattern.test(trimmed)) {
    const key = normalizeRegistrationKey(trimmed);
    return key ? { kind: "register", key } : null;
  }

  const id = normalizeSshCheckId(trimmed);
  if (!id) {
    return null;
  }

  return sshCheckUrlPattern.test(trimmed) ? { kind: "ssh-check", id } : { kind: "either", id };
}
