import { data } from "react-router";

import Link from "~/components/link";
import PageError from "~/components/page-error";
import PageHeader from "~/components/page-header";
import { Table, TableBody, TableHeader } from "~/components/table";
import { authContext, headscaleApiKeyContext, requestApiContext } from "~/server/context";
import { Capabilities } from "~/server/web/roles";
import { apiKeyMatchesPrefix } from "~/utils/api-key";
import { isNoExpiry } from "~/utils/node-info";
import { toastClientAction } from "~/utils/toast";

import type { Route } from "./+types/overview";
import { apiKeysAction } from "./actions";
import ApiKeyRow from "./api-key-row";
import AddApiKey from "./dialogs/add-api-key";

export async function loader({ request, context }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  const getRequestApi = context.get(requestApiContext);
  const serverApiKey = context.get(headscaleApiKeyContext);

  const { principal, api } = await getRequestApi(request);
  if (!auth.can(principal, Capabilities.owner)) {
    throw data("You don't have permission to do this. Ask your administrator for access.", {
      status: 403,
    });
  }

  const keys = await api.apiKeys.list();

  // Whether a key has expired is decided here, on the server's clock. Headscale
  // stamps an expired key with its own time, so a browser clock even a second
  // behind would still list a key it just expired as active.
  const now = Date.now();
  const listed = keys
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((key) => ({
      id: key.id,
      prefix: key.prefix,
      createdAt: key.createdAt,
      lastSeen: key.lastSeen,
      expiration: key.expiration,
      expired: !isNoExpiry(key.expiration) && new Date(key.expiration!).getTime() <= now,
      isServerKey: Boolean(serverApiKey && apiKeyMatchesPrefix(serverApiKey, key.prefix)),
      isSessionKey:
        principal.kind === "api_key" && apiKeyMatchesPrefix(principal.apiKey, key.prefix),
    }));

  return {
    keys: listed,
  };
}

export const action = apiKeysAction;
export const clientAction = toastClientAction;

export default function Page({ loaderData: { keys } }: Route.ComponentProps) {
  return (
    <>
      <PageHeader
        isSubpage
        actions={<AddApiKey />}
        description={
          <>
            Call the Headscale API without signing in.{" "}
            <Link external styled to="https://headscale.net/stable/about/api/">
              Docs
            </Link>
          </>
        }
        title="API keys"
      />
      {keys.length === 0 ? (
        <p className="text-muted text-sm">No API keys yet.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <TableHeader>Key prefix</TableHeader>
              <TableHeader>Created</TableHeader>
              <TableHeader>Last used</TableHeader>
              <TableHeader>Expires</TableHeader>
              <TableHeader className="w-40">
                <span className="sr-only">Actions</span>
              </TableHeader>
            </tr>
          </thead>
          <TableBody>
            {keys.map((key) => (
              <ApiKeyRow apiKey={key} key={key.id} />
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <PageError error={error} page="API keys" />;
}
