import { unstable_useRoute as useRoute } from "react-router";

import type { Locale } from "./locale";
import zhCN from "./zh-CN";

export type Message = keyof typeof zhCN;

export function translate(locale: Locale, message: Message): string {
  return locale === "zh-CN" ? zhCN[message] : message;
}

export function useTranslation() {
  const { loaderData } = useRoute("root");
  const locale = loaderData?.locale ?? "en";
  return (message: Message) => translate(locale, message);
}
