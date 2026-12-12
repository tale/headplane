import { Form } from "@base-ui/react/form";
import { useState } from "react";
import { redirect, Link as RouterLink, useFetcher } from "react-router";

import Avatar from "~/components/avatar";
import Button from "~/components/button";
import Callout from "~/components/callout";
import Input from "~/components/input";
import {
  authContext,
  headscaleContext,
  headscaleLiveStoreContext,
  requestApiContext,
} from "~/server/context";
import { usersResource } from "~/server/headscale/live-store";
import { ActionError, createAction } from "~/server/web/actions";
import { isUserPrincipal } from "~/server/web/auth";
import { Capabilities } from "~/server/web/roles";
import type { User } from "~/types";
import { type ActionResult, fieldValidator, ok } from "~/utils/form";
import { toastClientAction } from "~/utils/toast";
import { getUserDisplayName } from "~/utils/user";

import type { Route } from "./+types/profile";
import Shell, { SignedIn } from "./auth/login/shell";
import { displayName, profilePicUrl } from "./users/schemas";

function readOnlyReason(user: User, canUpdateUsers: boolean) {
  if (!canUpdateUsers) {
    return "Editing your profile needs Headscale 0.30.0 or newer.";
  }

  if (user.provider === "oidc") {
    return "Your identity provider manages this profile.";
  }
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  let principal: Awaited<ReturnType<typeof auth.require>>;
  try {
    principal = await auth.require(request);
  } catch {
    return redirect("/login");
  }

  if (!isUserPrincipal(principal) || !principal.user.headscaleUserId) {
    return redirect("/");
  }

  const { api } = await context.get(requestApiContext)(request);
  const users = await context.get(headscaleLiveStoreContext).get(usersResource, api);
  const user = users.data.find((u) => u.id === principal.user.headscaleUserId);
  if (!user) {
    return redirect("/");
  }

  return {
    email: principal.profile.email ?? principal.profile.name,
    hasDashboard: auth.can(principal, Capabilities.ui_access),
    readOnlyReason: readOnlyReason(
      user,
      context.get(headscaleContext).capabilities.usersCanBeUpdated,
    ),
    user: {
      name: getUserDisplayName(user),
      email: user.email,
      displayName: user.displayName ?? "",
      profilePicUrl: user.profilePicUrl ?? "",
    },
  };
}

export const action = createAction({
  async setup({ request, context }) {
    const { principal, api } = await context.get(requestApiContext)(request);
    const liveStore = context.get(headscaleLiveStoreContext);

    return {
      principal,
      api,
      canUpdateUsers: context.get(headscaleContext).capabilities.usersCanBeUpdated,
      refresh: () => liveStore.refresh(usersResource, api),
    };
  },
  intents: {
    update: {
      fields: { display_name: displayName, profile_pic_url: profilePicUrl },
      async handler(input, { principal, api, canUpdateUsers, refresh }) {
        // The user always comes from the session, never from the form.
        const id = isUserPrincipal(principal) ? principal.user.headscaleUserId : undefined;
        if (!id) {
          throw new ActionError("Your account isn't linked to a Headscale user.", 403);
        }

        const [user] = await api.users.list({ id });
        if (user?.id !== id) {
          throw new ActionError("Your Headscale user no longer exists.", 404);
        }

        const reason = readOnlyReason(user, canUpdateUsers);
        if (reason) {
          throw new ActionError(reason, 403);
        }

        await api.users.update(id, {
          displayName: input.display_name,
          profilePicUrl: input.profile_pic_url,
        });
        await refresh();
        return ok("Profile saved");
      },
    },
  },
});

export const clientAction = toastClientAction;

const validateDisplayName = fieldValidator(displayName);
const validateProfilePicUrl = fieldValidator(profilePicUrl);

export default function Page({ loaderData }: Route.ComponentProps) {
  const { email, hasDashboard, readOnlyReason, user } = loaderData;
  const fetcher = useFetcher<ActionResult>();
  const [picture, setPicture] = useState(user.profilePicUrl);
  const errors = fetcher.data?.ok === false ? fetcher.data.errors : undefined;
  const isReadOnly = readOnlyReason !== undefined;

  return (
    <Shell description="How you appear to the rest of the network." title="Your profile">
      <div className="mb-6 flex items-center gap-3">
        <Avatar
          className="size-12 text-base"
          // Remounts so a fixed URL isn't stuck on the broken-image fallback.
          key={picture}
          name={user.displayName || user.name}
          src={picture || undefined}
        />
        <div className="min-w-0">
          <p className="truncate font-medium">{user.name}</p>
          {user.email && <p className="text-muted truncate text-sm">{user.email}</p>}
        </div>
      </div>
      {isReadOnly && <Callout className="mb-6">{readOnlyReason}</Callout>}
      <Form
        className="flex flex-col gap-4"
        errors={errors}
        render={<fetcher.Form method="post" />}
        validationMode="onBlur"
      >
        <input name="intent" type="hidden" value="update" />
        <Input
          defaultValue={user.displayName}
          disabled={isReadOnly}
          label="Display name"
          name="display_name"
          validate={validateDisplayName}
        />
        <Input
          defaultValue={user.profilePicUrl}
          description="A link to an image. Leave empty to remove it."
          disabled={isReadOnly}
          label="Profile picture URL"
          name="profile_pic_url"
          onBlur={(event) => setPicture(event.currentTarget.value.trim())}
          placeholder="https://example.com/me.png"
          type="url"
          validate={validateProfilePicUrl}
        />
        {errors?.form && <Callout variant="error">{errors.form}</Callout>}
        <Button
          className="w-full"
          disabled={isReadOnly}
          pending={fetcher.state !== "idle"}
          type="submit"
          variant="primary"
        >
          Save
        </Button>
        <Button className="w-full" nativeButton={false} render={<RouterLink to="/" />}>
          {hasDashboard ? "Back to dashboard" : "Back"}
        </Button>
      </Form>
      {!isReadOnly && (
        <p className="text-muted mt-6 text-sm">
          Only an administrator can change your username and email, since access rules refer to
          them.
        </p>
      )}
      <SignedIn name={email} />
    </Shell>
  );
}
