import { createCookie } from "react-router";

export type TimezonePreference = "server" | "local";

export interface TimezoneCookie {
  mode: TimezonePreference;
  zone?: string;
}

let cookie = createCookie("timezone", {
  maxAge: 34560000,
  sameSite: "lax",
});

export function isValidTimezonePreference(val: unknown): val is TimezonePreference {
  return typeof val === "string" && ["server", "local"].includes(val);
}

// Only zones Intl knows are accepted; anything else would make every
// formatter on the page throw.
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || zone.length === 0) {
    return false;
  }

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export async function getTimezonePreference(request: Request): Promise<TimezoneCookie> {
  const header = request.headers.get("Cookie");
  const vals = await cookie.parse(header);
  if (vals?.mode === "local") {
    return { mode: "local", ...(isValidTimeZone(vals.zone) ? { zone: vals.zone } : {}) };
  }

  return { mode: "server" };
}

export function setTimezonePreference(mode: TimezonePreference, zone?: string) {
  if (mode === "server") {
    return cookie.serialize({}, { expires: new Date(0), maxAge: 0 });
  }

  return cookie.serialize({ mode: "local", ...(isValidTimeZone(zone) ? { zone } : {}) });
}
