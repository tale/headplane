import { useMemo, useState } from "react";
import { data } from "react-router";

import Callout from "~/components/callout";
import FilterDropdown from "~/components/filter-dropdown";
import Link from "~/components/link";
import PageError from "~/components/page-error";
import PageHeader from "~/components/page-header";
import { SortHeader, type SortDirection, Table, TableBody, TableHeader } from "~/components/table";
import {
  appConfigContext,
  authContext,
  headscaleLiveStoreContext,
  requestApiContext,
} from "~/server/context";
import { usersResource } from "~/server/headscale/live-store";
import { isUserPrincipal } from "~/server/web/auth";
import { ownsHeadscaleUser } from "~/server/web/headscale-identity";
import { Capabilities } from "~/server/web/roles";
import type { PreAuthKey } from "~/types";
import type { User } from "~/types/User";
import log from "~/utils/log";
import { isNoExpiry } from "~/utils/node-info";
import { toastClientAction } from "~/utils/toast";
import { getUserDisplayName } from "~/utils/user";

import type { Route } from "./+types/overview";
import { authKeysAction } from "./actions";
import AuthKeyRow from "./auth-key-row";
import AddAuthKey from "./dialogs/add-auth-key";

export async function loader({ request, context }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  const config = context.get(appConfigContext);
  const getRequestApi = context.get(requestApiContext);
  const headscaleLiveStore = context.get(headscaleLiveStoreContext);

  const { principal, api } = await getRequestApi(request);
  const canGenerateAny = auth.can(principal, Capabilities.generate_authkeys);
  const canGenerateOwn = auth.can(principal, Capabilities.generate_own_authkeys);
  if (!canGenerateAny && !canGenerateOwn) {
    throw data("You don't have permission to do this. Ask your administrator for access.", {
      status: 403,
    });
  }

  // Self-service users only see their own user and its keys.
  const usersSnap = await headscaleLiveStore.get(usersResource, api);
  const users = canGenerateAny
    ? usersSnap.data
    : usersSnap.data.filter((user) => ownsHeadscaleUser(principal, user));

  let keys: { user: User | null; preAuthKeys: PreAuthKey[] }[];
  let missing: { user: User; error: unknown }[] = [];

  // Try fetching all keys at once (Headscale 0.28+), fall back to per-user
  let allKeys: PreAuthKey[] | null = null;
  if (api.preAuthKeys.listAll) {
    try {
      allKeys = await api.preAuthKeys.listAll();
    } catch {
      // Treat any failure as "no global list available" and fall through.
    }
  }

  if (allKeys !== null) {
    const keysByUser = new Map<string | null, PreAuthKey[]>();
    for (const key of allKeys) {
      const userId = key.user?.id ?? null;
      const existing = keysByUser.get(userId) ?? [];
      existing.push(key);
      keysByUser.set(userId, existing);
    }

    keys = [];
    const tagOnly = keysByUser.get(null);
    if (canGenerateAny && tagOnly?.length) {
      keys.push({ preAuthKeys: tagOnly, user: null });
    }
    for (const user of users) {
      const userKeys = keysByUser.get(user.id);
      if (userKeys?.length) {
        keys.push({ preAuthKeys: userKeys, user });
      }
    }
  } else {
    type FetchResult =
      | { success: true; user: User; preAuthKeys: PreAuthKey[] }
      | { success: false; user: User; error: unknown; preAuthKeys: [] };

    const results: FetchResult[] = await Promise.all(
      users
        .filter((u) => u.id?.length > 0)
        .map(async (user) => {
          try {
            const preAuthKeys = await api.preAuthKeys.listForUser(user.id);
            return { preAuthKeys, success: true as const, user };
          } catch (error) {
            log.error("api", "GET /v1/preauthkey for %s: %o", user.name, error);
            return { error, preAuthKeys: [] as const, success: false as const, user };
          }
        }),
    );

    keys = results
      .filter(({ success }) => success)
      .map(({ user, preAuthKeys }) => ({ preAuthKeys, user }));

    missing = results
      .filter((r): r is Extract<FetchResult, { success: false }> => !r.success)
      .map(({ user, error }) => ({ error, user }));
  }

  return {
    access: canGenerateAny || canGenerateOwn,
    currentHeadscaleUserId: isUserPrincipal(principal) ? principal.user.headscaleUserId : undefined,
    currentSubject: isUserPrincipal(principal) ? principal.user.subject : undefined,
    keys,
    missing,
    selfServiceOnly: !canGenerateAny && canGenerateOwn,
    url: config.headscale.public_url ?? config.headscale.url,
    users,
  };
}

export const action = authKeysAction;
export const clientAction = toastClientAction;

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "expired", label: "Expired" },
] as const;

const YES_NO = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
] as const;

type Status = (typeof STATUS_OPTIONS)[number]["value"];
type YesNo = (typeof YES_NO)[number]["value"];
type SortField = "user" | "expires" | "created";

const TAG_ONLY = "__tag_only";

function matchesYesNo(filter: YesNo | null, value: boolean) {
  return filter === null || (filter === "yes") === value;
}

// Headscale only marks single-use keys as used, so reusable keys never match
// either answer of the Used filter.
function matchesUsed(filter: YesNo | null, key: PreAuthKey) {
  return filter === null || (!key.reusable && matchesYesNo(filter, key.used));
}

// Keys without an expiry sort as never expiring, after every real date.
function expiresAt(key: PreAuthKey) {
  return isNoExpiry(key.expiration) ? Infinity : Date.parse(key.expiration);
}

function compareNumbers(a: number, b: number) {
  return a === b ? 0 : a < b ? -1 : 1;
}

export default function Page({
  loaderData: {
    keys,
    missing,
    users,
    url,
    access,
    selfServiceOnly,
    currentHeadscaleUserId,
    currentSubject,
  },
}: Route.ComponentProps) {
  const [selectedUser, setSelectedUser] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>("active");
  const [reusable, setReusable] = useState<YesNo | null>(null);
  const [ephemeral, setEphemeral] = useState<YesNo | null>(null);
  const [used, setUsed] = useState<YesNo | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>("created");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const allKeys = keys.flatMap(({ preAuthKeys }) => preAuthKeys);

  const userOptions = [
    ...keys
      .filter((k): k is { user: User; preAuthKeys: PreAuthKey[] } => k.user !== null)
      .map(({ user }) => ({ value: user.id, label: getUserDisplayName(user) })),
    ...(keys.some(({ user }) => user === null) ? [{ value: TAG_ONLY, label: "Tags only" }] : []),
  ];

  const tagOptions = [...new Set(allKeys.flatMap((key) => key.aclTags))]
    .sort()
    .map((value) => ({ value, label: value }));

  function handleSort(field: SortField) {
    if (field === sortField) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
      return;
    }

    setSortField(field);
    setSortDirection(field === "created" ? "desc" : "asc");
  }

  const filteredKeys = useMemo(() => {
    const now = new Date();
    const direction = sortDirection === "asc" ? 1 : -1;
    const names = new Map(users.map((user) => [user.id, getUserDisplayName(user)]));
    const userName = (key: PreAuthKey) => (key.user ? (names.get(key.user.id) ?? "") : "Tags only");

    return keys
      .filter(({ user }) => {
        if (selectedUser === null) {
          return true;
        }

        if (selectedUser === TAG_ONLY) {
          return user === null;
        }

        return user?.id === selectedUser;
      })
      .flatMap(({ preAuthKeys }) => preAuthKeys)
      .filter((key) => {
        const isPastExpiry = new Date(key.expiration) < now;

        return (
          (status === null || (status === "expired") === isPastExpiry) &&
          matchesYesNo(reusable, key.reusable) &&
          matchesYesNo(ephemeral, key.ephemeral) &&
          matchesUsed(used, key) &&
          (tag === null || key.aclTags.includes(tag))
        );
      })
      .sort((a, b) => {
        switch (sortField) {
          case "user":
            return userName(a).localeCompare(userName(b)) * direction;
          case "expires":
            return compareNumbers(expiresAt(a), expiresAt(b)) * direction;
          case "created":
            return (Date.parse(a.createdAt) - Date.parse(b.createdAt)) * direction;
        }
      });
  }, [keys, users, selectedUser, status, reusable, ephemeral, used, tag, sortField, sortDirection]);

  const sortProps = { sortField, sortDirection, onSort: handleSort };

  return (
    <>
      <PageHeader
        isSubpage
        actions={
          access ? (
            <AddAuthKey
              currentHeadscaleUserId={currentHeadscaleUserId}
              currentSubject={currentSubject}
              selfServiceOnly={selfServiceOnly}
              url={url}
              users={users}
            />
          ) : undefined
        }
        description={
          <>
            Register machines without signing in.{" "}
            <Link external styled to="https://tailscale.com/kb/1085/auth-keys/">
              Docs
            </Link>
          </>
        }
        title="Auth keys"
      />
      {!access && (
        <Callout className="mb-6">
          Your permissions don't allow creating auth keys. Ask an administrator to create one for
          you.
        </Callout>
      )}
      {missing.length > 0 && (
        <Callout className="mb-6" title="Some keys couldn't be loaded" variant="error">
          Headplane couldn't fetch the keys for{" "}
          {missing.map(({ user }) => getUserDisplayName(user)).join(", ")}. Check the server logs
          for details.
        </Callout>
      )}
      {allKeys.length === 0 ? (
        <p className="text-muted text-sm">No auth keys yet.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {userOptions.length > 1 && (
              <FilterDropdown
                label="User"
                onChange={setSelectedUser}
                options={userOptions}
                value={selectedUser}
              />
            )}
            <FilterDropdown
              label="Status"
              onChange={(value) => setStatus(value as Status | null)}
              options={STATUS_OPTIONS}
              value={status}
            />
            <FilterDropdown
              label="Reusable"
              onChange={(value) => setReusable(value as YesNo | null)}
              options={YES_NO}
              value={reusable}
            />
            <FilterDropdown
              label="Ephemeral"
              onChange={(value) => setEphemeral(value as YesNo | null)}
              options={YES_NO}
              value={ephemeral}
            />
            <FilterDropdown
              label="Used"
              onChange={(value) => setUsed(value as YesNo | null)}
              options={YES_NO}
              value={used}
            />
            {tagOptions.length > 0 && (
              <FilterDropdown label="Tag" onChange={setTag} options={tagOptions} value={tag} />
            )}
            <span className="text-muted ml-auto text-xs tabular-nums">
              {filteredKeys.length} {filteredKeys.length === 1 ? "key" : "keys"}
            </span>
          </div>
          {filteredKeys.length === 0 ? (
            <p className="text-muted border-line border-t py-2.5 text-sm">
              No keys match these filters.
            </p>
          ) : (
            <Table>
              <thead>
                <tr>
                  <TableHeader>Key</TableHeader>
                  <SortHeader field="user" {...sortProps}>
                    User
                  </SortHeader>
                  <TableHeader>Tags</TableHeader>
                  <TableHeader>Reusable</TableHeader>
                  <TableHeader>Ephemeral</TableHeader>
                  <TableHeader>Used</TableHeader>
                  <SortHeader field="expires" {...sortProps}>
                    Expires
                  </SortHeader>
                  <SortHeader field="created" {...sortProps}>
                    Created
                  </SortHeader>
                  <TableHeader className="w-20">
                    <span className="sr-only">Actions</span>
                  </TableHeader>
                </tr>
              </thead>
              <TableBody>
                {filteredKeys.map((key) => {
                  // Headscale reports some users by email instead of id.
                  // https://github.com/juanfont/headscale/issues/2520
                  const user = key.user ? users.find((u) => u.id === key.user?.id) : null;
                  if (user === undefined) {
                    return null;
                  }

                  return <AuthKeyRow authKey={key} key={key.id} user={user} />;
                })}
              </TableBody>
            </Table>
          )}
        </>
      )}
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <PageError error={error} page="auth keys" />;
}
