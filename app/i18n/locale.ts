import { createCookie } from "react-router";

export const languages = { en: "English", "zh-CN": "简体中文" } as const;
export type Locale = keyof typeof languages;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && Object.hasOwn(languages, value);
}

export const localeCookie = createCookie("headplane_locale", {
  httpOnly: true,
  sameSite: "lax",
  maxAge: 365 * 24 * 60 * 60,
});

export async function getLocale(request: Request): Promise<Locale> {
  const saved = await localeCookie.parse(request.headers.get("Cookie"));
  if (isLocale(saved)) return saved;

  const preferences = (request.headers.get("Accept-Language") ?? "")
    .toLowerCase()
    .split(",")
    .map((part) => {
      const [tag, weight = "1"] = part.trim().split(/\s*;\s*q=/);
      return { tag, weight: Number(weight) };
    })
    .filter(({ weight }) => weight > 0 && weight <= 1)
    .sort((a, b) => b.weight - a.weight);

  for (const { tag } of preferences) {
    if (/^en(-|$)/.test(tag)) return "en";
    if (/^zh(-(hans|cn|sg)(-|$)|$)/.test(tag)) return "zh-CN";
  }
  return "en";
}
