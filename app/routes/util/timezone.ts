import { data, redirect } from "react-router";

import {
  isValidTimezonePreference,
  isValidTimeZone,
  setTimezonePreference,
} from "~/utils/timezone";

import type { Route } from "./+types/timezone";

export async function action({ request }: Route.ActionArgs) {
  const formData = await request.formData();
  const timezone = formData.get("timezone");
  const zone = formData.get("zone");
  const rawReturnTo = formData.get("returnTo");

  if (!timezone || !isValidTimezonePreference(timezone)) {
    throw data("Bad Request", { status: 400 });
  }

  // The browser sends its own zone along with "local"; an unknown zone is
  // dropped so the cookie never stores a value Intl would reject.
  const validZone = typeof zone === "string" && isValidTimeZone(zone) ? zone : undefined;
  const setCookie = await setTimezonePreference(timezone, validZone);

  // Background zone sync omits returnTo so React Router revalidates loaders
  // without triggering a redirect navigation.
  if (rawReturnTo === null) {
    return data({ ok: true }, { headers: { "Set-Cookie": setCookie } });
  }

  return redirect(safeRedirect(rawReturnTo), {
    headers: {
      "Set-Cookie": setCookie,
    },
  });
}

function hasControlChar(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function safeRedirect(to: FormDataEntryValue | null) {
  if (!to || typeof to !== "string") {
    return "/";
  }

  if (!to.startsWith("/") || to.startsWith("//") || to.includes("\\") || hasControlChar(to)) {
    return "/";
  }

  const resolved = URL.parse(to, "http://localhost");
  if (!resolved || resolved.origin !== "http://localhost") {
    return "/";
  }

  return to;
}
