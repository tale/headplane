import * as v from "valibot";
import { describe, expect, test } from "vitest";

import { displayName, profilePicUrl } from "~/routes/users/schemas";
import { parseValues } from "~/utils/form";

const schema = v.object({ display_name: displayName, profile_pic_url: profilePicUrl });

describe("profile fields", () => {
  test("are trimmed, and empty or missing values clear the field", () => {
    expect(
      parseValues(schema, { display_name: "  Ada  ", profile_pic_url: " https://a.test/a.png " }),
    ).toEqual({
      ok: true,
      data: { display_name: "Ada", profile_pic_url: "https://a.test/a.png" },
    });
    expect(parseValues(schema, { display_name: "   " })).toEqual({
      ok: true,
      data: { display_name: "", profile_pic_url: "" },
    });
  });

  test("refuse pictures that aren't absolute http or https URLs", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:image/png;base64,AA",
      "/me.png",
      "me.png",
      "https://user:secret@a.test/a.png",
    ]) {
      expect(parseValues(schema, { profile_pic_url: url }), url).toEqual({
        ok: false,
        errors: { profile_pic_url: "Enter a full http or https URL." },
      });
    }

    expect(parseValues(schema, { profile_pic_url: "http://a.test/a.png" }).ok).toBe(true);
  });

  test("refuse values longer than Headscale stores", () => {
    const longUrl = `https://a.test/${"a".repeat(2048)}`;

    expect(parseValues(schema, { display_name: "a".repeat(129) }).ok).toBe(false);
    expect(parseValues(schema, { display_name: ` ${"a".repeat(128)} ` }).ok).toBe(true);
    expect(parseValues(schema, { profile_pic_url: longUrl }).ok).toBe(false);
  });
});
