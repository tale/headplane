import { data } from "react-router";

import { isLocale, localeCookie } from "~/i18n/locale";

import type { Route } from "./+types/locale";

export async function action({ request }: Route.ActionArgs) {
  const locale = (await request.formData()).get("locale");
  if (!isLocale(locale)) throw data("Invalid locale", { status: 400 });
  return data(null, { headers: { "Set-Cookie": await localeCookie.serialize(locale) } });
}
