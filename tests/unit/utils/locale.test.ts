import { describe, expect, test } from "vitest";

import { translate } from "~/i18n";
import { getLocale, isLocale, localeCookie } from "~/i18n/locale";

describe("interface language", () => {
  test.each([
    ["zh-Hans-CN, en;q=0.7", "zh-CN"],
    ["zh-CN;q=0.3, en-US;q=0.8", "en"],
    ["fr, zh;q=0.8", "zh-CN"],
    ["zh-TW, en", "en"],
    ["zh-CN;q=0", "en"],
    ["", "en"],
  ])("negotiates %s", async (header, expected) => {
    const request = new Request("https://example.org", { headers: { "Accept-Language": header } });
    expect(await getLocale(request)).toBe(expected);
  });

  test("a saved language overrides browser preferences for that request only", async () => {
    const cookie = (await localeCookie.serialize("en")).split(";")[0];
    const request = (value: string) =>
      new Request("https://example.org", {
        headers: { cookie: value, "Accept-Language": "zh-CN" },
      });
    const [first, second] = await Promise.all([getLocale(request(cookie)), getLocale(request(""))]);
    expect(translate(first, "Users")).toBe("Users");
    expect(translate(second, "Users")).toBe("用户");
  });

  test("rejects unsupported and inherited keys", () => {
    expect(isLocale("constructor")).toBe(false);
    expect(isLocale("fr")).toBe(false);
  });
});
