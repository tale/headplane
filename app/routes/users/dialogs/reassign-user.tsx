import { useState } from "react";

import ActionDialog from "~/components/action-dialog";
import Link from "~/components/link";
import RadioGroup from "~/components/radio-group";
import { isBuiltInRole } from "~/server/web/roles";
import type { RoleId } from "~/server/web/roles";

interface ReassignProps {
  headplaneUserId: string;
  displayName: string;
  role: RoleId;
  roleOptions: { id: string; name: string }[];
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
}

export default function ReassignUser({
  headplaneUserId,
  displayName,
  role,
  roleOptions,
  isOpen,
  setIsOpen,
}: ReassignProps) {
  const [selected, setSelected] = useState<string>(role);

  return (
    <ActionDialog
      description={
        <>
          Roles decide what the user can access in Headplane.{" "}
          <Link external styled to="https://tailscale.com/kb/1138/user-roles">
            Docs
          </Link>
        </>
      }
      fields={{ headplane_user_id: headplaneUserId }}
      intent="reassign"
      isDisabled={selected === role}
      onOpenChange={setIsOpen}
      open={isOpen}
      submitLabel="Change role"
      title={`Change role for ${displayName}`}
    >
      <RadioGroup
        className="gap-4"
        label="Role"
        name="role"
        onValueChange={setSelected}
        value={selected}
      >
        {roleOptions.map(({ id, name }) => (
          <RadioGroup.Radio key={id} label={name} value={id}>
            <div>
              <p className="font-medium">{name}</p>
              {isBuiltInRole(id) && <p className="text-muted">{roleDescription(id)}</p>}
            </div>
          </RadioGroup.Radio>
        ))}
      </RadioGroup>
    </ActionDialog>
  );
}

function roleDescription(role: string) {
  switch (role) {
    case "admin":
      return "Can view the admin console, manage network, machine, and user settings.";
    case "network_admin":
      return "Can view the admin console and manage ACLs and network settings. Cannot manage machines or users.";
    case "it_admin":
      return "Can view the admin console and manage machines and users. Cannot manage ACLs or network settings.";
    case "auditor":
      return "Can view the admin console.";
    case "viewer":
      return "Can view machines, users, and generate their own auth keys.";
    case "personal":
      return "Can view their own account and manage their own devices and auth keys.";
    case "member":
      return "Cannot view the admin console.";
    default:
      return "No description available.";
  }
}
