import { createCookie } from "react-router";
import { describe, expect, test } from "vitest";

import { action as timezoneAction } from "~/routes/util/timezone";
import { formatDateTime, formatShortDate, resolveTimeZone } from "~/utils/time";
import {
  getTimezonePreference,
  isValidTimezonePreference,
  isValidTimeZone,
  setTimezonePreference,
} from "~/utils/timezone";

const INSTANT = new Date("2026-06-15T01:30:00Z");
const rawCookie = createCookie("timezone");

function requestWithCookie(cookie: string | null) {
  return new Request("http://localhost/", {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

async function postTimezone(form: Record<string, string>) {
  return timezoneAction({
    request: new Request("http://localhost/api/timezone", {
      method: "POST",
      body: new URLSearchParams(form),
    }),
    params: {},
    context: undefined as never,
    url: new URL("http://localhost/api/timezone"),
  } as never);
}

describe("timezone preference cookies", () => {
  test("validates preference modes and time zones", () => {
    expect(isValidTimezonePreference("server")).toBe(true);
    expect(isValidTimezonePreference("local")).toBe(true);
    expect(isValidTimezonePreference("browser")).toBe(false);
    expect(isValidTimezonePreference(undefined)).toBe(false);

    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("US/Eastern")).toBe(true);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
  });

  test("defaults to server time without a cookie", async () => {
    expect(await getTimezonePreference(requestWithCookie(null))).toEqual({ mode: "server" });
  });

  test("round-trips a valid local preference and clears on server time", async () => {
    const local = await setTimezonePreference("local", "Asia/Tokyo");
    expect(await getTimezonePreference(requestWithCookie(local))).toEqual({
      mode: "local",
      zone: "Asia/Tokyo",
    });

    const cleared = await setTimezonePreference("server");
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toMatch(/expires=Thu, 01 Jan 1970/i);
    expect(await getTimezonePreference(requestWithCookie(cleared))).toEqual({ mode: "server" });
  });

  test("ignores unknown modes, invalid zones, and malformed cookies", async () => {
    const unknownMode = await rawCookie.serialize({ mode: "browser", zone: "Asia/Tokyo" });
    expect(await getTimezonePreference(requestWithCookie(unknownMode))).toEqual({
      mode: "server",
    });

    const invalidZone = await rawCookie.serialize({ mode: "local", zone: "Mars/Olympus_Mons" });
    expect(await getTimezonePreference(requestWithCookie(invalidZone))).toEqual({
      mode: "local",
    });

    expect(await getTimezonePreference(requestWithCookie("timezone=%%%not-json%%%"))).toEqual({
      mode: "server",
    });
  });
});

describe("timezone action", () => {
  test("returns 200 without redirecting when returnTo is omitted", async () => {
    const res = (await postTimezone({ timezone: "local", zone: "Asia/Tokyo" })) as {
      init?: { headers?: Record<string, string> };
      data: unknown;
    };
    expect(res.data).toEqual({ ok: true });
    expect(res.init?.headers?.["Set-Cookie"]).toMatch(/^timezone=/);
  });

  test.each([
    { returnTo: "/machines?q=foo", expected: "/machines?q=foo" },
    { returnTo: "//evil.example", expected: "/" },
    { returnTo: "/\\evil.example", expected: "/" },
    { returnTo: "/machines\r\nSet-Cookie: x=1", expected: "/" },
  ])("sanitizes returnTo %j to %s", async ({ returnTo, expected }) => {
    const res = (await postTimezone({
      timezone: "local",
      zone: "Asia/Tokyo",
      returnTo,
    })) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(expected);
  });
});

describe("resolveTimeZone and formatting", () => {
  test("falls back to serverTimeZone when local browser zone is missing or invalid", () => {
    expect(
      resolveTimeZone({
        mode: "local",
        serverTimeZone: "UTC",
        browserTimeZone: "America/New_York",
      }),
    ).toBe("America/New_York");
    expect(
      resolveTimeZone({
        mode: "local",
        serverTimeZone: "UTC",
        browserTimeZone: "Mars/Olympus_Mons",
      }),
    ).toBe("UTC");
    expect(resolveTimeZone({ mode: "local", serverTimeZone: "UTC" })).toBe("UTC");
    expect(resolveTimeZone({ mode: "server", serverTimeZone: "" })).toBeUndefined();
  });

  // 01:30 UTC on June 15 is still June 14 in New York and already June 15
  // in Tokyo, so the zones produce different calendar dates.
  test("formats date and time in the requested zone", () => {
    expect(formatDateTime(INSTANT, "UTC")).toBe("Jun 15, 2026, 1:30:00 AM");
    expect(formatDateTime(INSTANT, "America/New_York")).toBe("Jun 14, 2026, 9:30:00 PM");
    expect(formatDateTime(INSTANT, "Asia/Tokyo")).toBe("Jun 15, 2026, 10:30:00 AM");

    expect(formatShortDate(INSTANT, "UTC")).toBe("Jun 15, 2026");
    expect(formatShortDate(INSTANT, "America/New_York")).toBe("Jun 14, 2026");
    expect(formatShortDate(INSTANT, "Asia/Tokyo")).toBe("Jun 15, 2026");
  });

  test("preserves formatting options when zone is invalid or undefined", () => {
    const expectedDateTime = new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(INSTANT);
    const expectedShortDate = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(INSTANT);

    expect(formatDateTime(INSTANT)).toBe(expectedDateTime);
    expect(formatDateTime(INSTANT, "Mars/Olympus_Mons")).toBe(expectedDateTime);
    expect(formatShortDate(INSTANT)).toBe(expectedShortDate);
    expect(formatShortDate(INSTANT, "Mars/Olympus_Mons")).toBe(expectedShortDate);
  });

  test("does not throw on invalid dates", () => {
    expect(formatDateTime(new Date("invalid"), "UTC")).toBe("Invalid Date");
    expect(formatShortDate(new Date("invalid"), "UTC")).toBe("Invalid Date");
  });
});
