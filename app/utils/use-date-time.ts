import { unstable_useRoute as useRoute } from "react-router";

import { formatDateTime, formatShortDate, resolveTimeZone } from "./time";

/**
 * Formats dates in the timezone the user picked in the account menu. When
 * local time is selected before the browser zone is stored, SSR and the
 * initial client render both use the server zone so hydration matches.
 */
export function useDateTime() {
  const root = useRoute("root");
  const loaderData = root?.loaderData;
  const timeZone = resolveTimeZone({
    mode: loaderData?.timezone ?? "server",
    serverTimeZone: loaderData?.serverTimeZone,
    browserTimeZone: loaderData?.browserTimeZone,
  });

  return {
    formatDateTime: (date: Date) => formatDateTime(date, timeZone),
    formatShortDate: (date: Date) => formatShortDate(date, timeZone),
  };
}
