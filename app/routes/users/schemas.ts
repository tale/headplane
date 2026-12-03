import * as v from "valibot";

import { validateUsername } from "~/utils/user";

export const username = v.pipe(
  v.string(),
  v.check((name) => validateUsername(name) === undefined, "Enter a valid username."),
);

// Limits mirror Headscale's `UpdateUserBody`; an empty value clears the field.
export const displayName = v.pipe(
  v.optional(v.string(), ""),
  v.trim(),
  v.maxLength(128, "Use 128 characters or fewer."),
);

export const profilePicUrl = v.pipe(
  v.optional(v.string(), ""),
  v.trim(),
  v.maxLength(2048, "Use 2048 characters or fewer."),
  v.check((url) => url === "" || isPictureUrl(url), "Enter a full http or https URL."),
);

// Headscale also refuses URLs that carry a username or password.
function isPictureUrl(value: string) {
  const url = URL.parse(value);
  return url !== null && /^https?:$/.test(url.protocol) && !url.username && !url.password;
}
