import { CloudOff } from "lucide-react";
import { Outlet, redirect, type ShouldRevalidateFunction, useRouteLoaderData } from "react-router";

import Callout from "~/components/callout";
import Link from "~/components/link";
import PageError from "~/components/page-error";
import {
  appConfigContext,
  authContext,
  headscaleConfigContext,
  headscaleContext,
  headscaleLiveStoreContext,
} from "~/server/context";
import { isDataUnauthorizedError } from "~/server/headscale/api/error-client";
import { usersResource } from "~/server/headscale/live-store";
import { isPersonalPrincipal, isUserPrincipal } from "~/server/web/auth";
import { Capabilities } from "~/server/web/roles";
import log from "~/utils/log";

import type { Route } from "./+types/app";
import ErrorPage from "./error-page";
import Footer from "./footer";
import Header from "./header";
import Scrollbar from "./scrollbar";

export const shouldRevalidate: ShouldRevalidateFunction = ({
  currentUrl,
  nextUrl,
  formAction,
  defaultShouldRevalidate,
}) => {
  if (formAction) {
    return defaultShouldRevalidate;
  }

  // Allow programmatic revalidations (e.g. SSE-triggered) where the URL hasn't changed
  if (currentUrl.href === nextUrl.href) {
    return defaultShouldRevalidate;
  }

  return false;
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  const config = context.get(appConfigContext);
  const headscale = context.get(headscaleContext);
  const headscaleConfig = context.get(headscaleConfigContext);
  const headscaleLiveStore = context.get(headscaleLiveStoreContext);

  try {
    const principal = await auth.require(request);
    if (isPersonalPrincipal(principal)) {
      return { scoped: true as const };
    }
    const api = headscale.client(auth.getHeadscaleApiKey(principal));

    const user = isUserPrincipal(principal)
      ? {
          email: principal.profile.email,
          name: principal.profile.name,
          picture: principal.profile.picture,
          subject: principal.user.subject,
          username: principal.profile.username,
        }
      : { name: principal.displayName, subject: "api_key" };

    // MARK: The session should stay valid if Headscale isn't healthy
    const isHealthy = await headscale.health();
    if (isHealthy) {
      try {
        await api.apiKeys.list();
      } catch (error) {
        if (isDataUnauthorizedError(error)) {
          const displayName = isUserPrincipal(principal)
            ? principal.profile.name
            : principal.displayName;
          log.warn("auth", "Logging out %s due to expired API key", displayName);
          return redirect("/login", {
            headers: {
              "Set-Cookie": await auth.destroySession(request),
            },
          });
        }
      }

      // Self-heal: if the linked Headscale user was deleted, clear the
      // stale link so the user gets prompted to re-link.
      if (isUserPrincipal(principal) && principal.user.headscaleUserId) {
        try {
          const usersSnap = await headscaleLiveStore.get(usersResource, api);
          if (!usersSnap.data.some((u) => u.id === principal.user.headscaleUserId)) {
            await auth.unlinkHeadscaleUser(principal.user.id);
          }
        } catch {
          // API call failed, skip validation
        }
      }
    }

    return {
      scoped: false as const,
      access: {
        dns: auth.can(principal, Capabilities.read_network),
        machines: auth.can(principal, Capabilities.read_machines),
        policy: auth.can(principal, Capabilities.read_policy),
        settings: auth.can(principal, Capabilities.read_feature),
        ui: auth.can(principal, Capabilities.ui_access),
        users: auth.can(principal, Capabilities.read_users),
      },
      baseUrl: config.headscale.public_url ?? config.headscale.url,
      configAvailable: headscaleConfig.readable(),
      isDebug: config.debug,
      isHealthy,
      user,
    };
  } catch (error) {
    if (error instanceof Response && error.status === 403) throw error;
    return redirect("/login", {
      headers: {
        "Set-Cookie": await auth.destroySession(request),
      },
    });
  }
}

export default function AppLayout({ loaderData }: Route.ComponentProps) {
  if (loaderData.scoped)
    return (
      <main className="container mt-4 mb-24">
        <Link styled to="/personal">
          Back to self-service
        </Link>
        <Outlet />
      </main>
    );
  return (
    <>
      <Header
        access={loaderData.access}
        configAvailable={loaderData.configAvailable}
        user={loaderData.user}
      />
      <main className="container mt-4 mb-24 overscroll-contain">
        {!loaderData.isHealthy && (
          <Callout
            className="mb-4"
            icon={<CloudOff />}
            title="Can't reach Headscale"
            variant="error"
          >
            Some data may be out of date, and changes won't save until it's back.
          </Callout>
        )}
        <Outlet />
      </main>
      <Footer isDebug={loaderData.isDebug} baseUrl={loaderData.baseUrl} />
      <Scrollbar />
    </>
  );
}

// Child routes without their own boundary land here. Keep the header when
// the layout's data loaded, so a broken page doesn't take the app down.
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const data = useRouteLoaderData<typeof loader>("layout/app");
  if (!data || data.scoped) {
    return <ErrorPage error={error} />;
  }

  return (
    <>
      <Header access={data.access} configAvailable={data.configAvailable} user={data.user} />
      <main className="container mt-4 mb-24">
        <PageError error={error} />
      </main>
      <Footer baseUrl={data.baseUrl} isDebug={data.isDebug} />
      <Scrollbar />
    </>
  );
}
