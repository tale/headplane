import Avatar from "~/components/avatar";
import Chip from "~/components/chip";
import type { Role } from "~/server/web/roles";
import { formatTimeDelta } from "~/utils/time";

import type { HeadplaneUserData, UnlinkedHeadscaleUser } from "../overview";
import HeadscaleUserMenu from "./headscale-user-menu";
import MachinesSeen from "./machines-seen";
import MenuOptions from "./menu";

interface HeadplaneUserCardProps {
  user: HeadplaneUserData;
  headscaleUsers: { id: string; name: string; claimed: boolean }[];
  isSelf?: boolean;
  isOwner?: boolean;
  canEditGroups?: boolean;
  policyGroups?: string[];
  policyHasComments?: boolean;
}

/**
 * Mobile-only stacked rendering of a Headplane user. Mirrors the desktop table
 * row (user / role / last login / status / actions) without horizontal scroll.
 */
export function HeadplaneUserCard({
  user,
  headscaleUsers,
  isSelf,
  isOwner,
  canEditGroups,
  policyGroups,
  policyHasComments,
}: HeadplaneUserCardProps) {
  const displayName = user.linkedHeadscaleUser?.displayName || user.name || user.email || user.sub;
  const displayUsername =
    user.linkedHeadscaleUser?.displayName &&
    user.linkedHeadscaleUser.displayName !== user.linkedHeadscaleUser.name
      ? user.linkedHeadscaleUser.name
      : undefined;
  const displayEmail = user.linkedHeadscaleUser?.email ?? user.email;

  return (
    <div className="border-line bg-surface hover:bg-hover rounded-lg border p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-3">
          <Avatar className="size-10" name={displayName} src={user.profilePicUrl} />
          <div className="min-w-0">
            <p className="truncate leading-snug font-semibold">{displayName}</p>
            {displayUsername && <p className="text-muted truncate text-sm">{displayUsername}</p>}
            {displayEmail && <p className="break-anywhere text-muted text-sm">{displayEmail}</p>}
            {!user.headscaleUserId && <p className="text-warn text-xs">Not linked</p>}
          </div>
        </div>
        <MenuOptions
          canEditGroups={canEditGroups}
          currentLink={user.headscaleUserId ?? undefined}
          headscaleUsers={headscaleUsers}
          isOwner={isOwner}
          isSelf={isSelf}
          policyGroups={policyGroups}
          policyHasComments={policyHasComments}
          user={user}
        />
      </div>

      {user.groups.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {user.groups.map((group) => (
            <Chip className="font-mono" key={group} text={group} />
          ))}
        </div>
      )}

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted">Role</dt>
        <dd className={user.role === "member" ? "text-muted" : undefined}>
          {mapRoleToName(user.role)}
        </dd>

        <dt className="text-muted">Last login</dt>
        <dd className="text-muted" suppressHydrationWarning>
          {user.lastLoginAt ? (
            <span title={new Date(user.lastLoginAt).toLocaleString()}>
              {formatTimeDelta(new Date(user.lastLoginAt))}
            </span>
          ) : (
            "Never"
          )}
        </dd>

        <dt className="text-muted">Status</dt>
        <dd>
          <MachinesSeen machines={user.machines} />
        </dd>
      </dl>
    </div>
  );
}

interface HeadscaleUserCardProps {
  user: UnlinkedHeadscaleUser;
  writable?: boolean;
  canEditGroups?: boolean;
  policyGroups?: string[];
  policyHasComments?: boolean;
}

export function HeadscaleUserCard({
  user,
  writable,
  canEditGroups,
  policyGroups,
  policyHasComments,
}: HeadscaleUserCardProps) {
  const displayName = user.displayName || user.name;
  const displayUsername =
    user.displayName && user.displayName !== user.name ? user.name : undefined;

  return (
    <div className="border-line bg-surface hover:bg-hover rounded-lg border p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-3">
          <Avatar className="size-10" name={displayName} src={user.profilePicUrl} />
          <div className="min-w-0">
            <p className="truncate leading-snug font-semibold">{displayName}</p>
            {displayUsername && <p className="text-muted truncate text-sm">{displayUsername}</p>}
            {user.email && <p className="break-anywhere text-muted text-sm">{user.email}</p>}
          </div>
        </div>
        {writable ? (
          <HeadscaleUserMenu
            canEditGroups={canEditGroups}
            policyGroups={policyGroups}
            policyHasComments={policyHasComments}
            user={user}
          />
        ) : null}
      </div>

      {user.groups.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {user.groups.map((group) => (
            <Chip className="font-mono" key={group} text={group} />
          ))}
        </div>
      )}

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted">Created</dt>
        <dd className="text-muted" suppressHydrationWarning>
          <span title={new Date(user.createdAt).toLocaleString()}>
            {formatTimeDelta(new Date(user.createdAt))}
          </span>
        </dd>

        <dt className="text-muted">Status</dt>
        <dd>
          <MachinesSeen machines={user.machines} />
        </dd>
      </dl>
    </div>
  );
}

function mapRoleToName(role: Role) {
  switch (role) {
    case "owner":
      return "Owner";
    case "admin":
      return "Admin";
    case "network_admin":
      return "Network Admin";
    case "it_admin":
      return "IT Admin";
    case "auditor":
      return "Auditor";
    case "viewer":
      return "Viewer";
    case "member":
      return "Member";
    default:
      return "Unknown";
  }
}
