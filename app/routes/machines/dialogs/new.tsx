import { Computer, FileKey2, Plus, ShieldCheck, ShieldX } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";

import ActionDialog from "~/components/action-dialog";
import CodeBlock from "~/components/code-block";
import Input from "~/components/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "~/components/menu";
import Select from "~/components/select";
import type { User } from "~/types";
import { normalizeAuthRequestId, normalizeRegistrationKey } from "~/utils/register-key";
import { getUserDisplayName, sortUsersByDisplayName } from "~/utils/user";

export interface NewMachineProps {
  server: string;
  users: User[];
  isDisabled?: boolean;
  disabledKeys?: string[];
  /**
   * A pending authentication request to review (`?auth_request=` in the
   * page's URL), which opens the approval dialog with it filled in.
   */
  authRequestId?: string;
}

function validateAuthRequest(value: unknown) {
  return normalizeAuthRequestId(String(value ?? ""))
    ? null
    : "Paste the hskey-authreq-... ID or the link the device printed.";
}

export default function NewMachine(data: NewMachineProps) {
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const canDecide = !data.disabledKeys?.includes("auth-request");
  const [isApproveOpen, setIsApproveOpen] = useState(Boolean(data.authRequestId) && canDecide);
  const [isRejectOpen, setIsRejectOpen] = useState(false);
  const navigate = useNavigate();

  return (
    <>
      <ActionDialog
        description="Run this on the device, then paste the key it prints."
        intent="register"
        onOpenChange={setIsRegisterOpen}
        open={isRegisterOpen}
        submitLabel="Register"
        title="Register a machine"
      >
        <CodeBlock>{`tailscale up --login-server=${data.server}`}</CodeBlock>
        <Input
          description="The registration URL or the full hskey-authreq-... key."
          label="Machine key"
          name="register_key"
          placeholder="hskey-authreq-XXXXXXXXXXXXXXXXXXXXXXXX"
          required
          validate={(value) =>
            normalizeRegistrationKey(String(value ?? ""))
              ? null
              : "Paste the registration URL or full hskey-authreq-... key."
          }
        />
        <Select
          items={sortUsersByDisplayName(data.users).map((user) => ({
            // Headscale's v1/node/register endpoint resolves the owner by
            // username via GetUserByName, so we must pass user.name (not id).
            value: user.name,
            label: getUserDisplayName(user),
          }))}
          label="Owner"
          name="user"
          placeholder="Select a user"
          required
        />
      </ActionDialog>
      <ActionDialog
        description="A device waiting for approval: an interactive login, or an SSH session to a machine whose access rule uses check. Approving lets it in."
        intent="approve_auth"
        onOpenChange={setIsApproveOpen}
        open={isApproveOpen}
        submitLabel="Approve"
        title="Approve an authentication request"
      >
        <Input
          defaultValue={data.authRequestId}
          description="The hskey-authreq-... ID, or the link the device printed."
          label="Authentication request"
          name="auth_id"
          placeholder="hskey-authreq-XXXXXXXXXXXXXXXXXXXXXXXX"
          required
          validate={validateAuthRequest}
        />
      </ActionDialog>
      <ActionDialog
        description="The waiting device is refused: its login or SSH session does not proceed."
        intent="reject_auth"
        isDestructive
        onOpenChange={setIsRejectOpen}
        open={isRejectOpen}
        submitLabel="Reject"
        title="Reject an authentication request"
      >
        <Input
          defaultValue={data.authRequestId}
          description="The hskey-authreq-... ID, or the link the device printed."
          label="Authentication request"
          name="auth_id"
          placeholder="hskey-authreq-XXXXXXXXXXXXXXXXXXXXXXXX"
          required
          validate={validateAuthRequest}
        />
      </ActionDialog>
      <Menu disabled={data.isDisabled}>
        <MenuTrigger className="bg-ink text-ink-fg hover:bg-ink/90 h-8 gap-1.5 rounded-md px-3 text-sm font-medium">
          <Plus className="size-3.5" />
          Add machine
        </MenuTrigger>
        <MenuContent>
          <MenuItem
            disabled={data.disabledKeys?.includes("register")}
            onClick={() => setIsRegisterOpen(true)}
          >
            <div className="flex items-center gap-x-3">
              <Computer className="w-4" />
              Register machine key
            </div>
          </MenuItem>
          <MenuItem
            disabled={data.disabledKeys?.includes("pre-auth")}
            onClick={() => navigate("/settings/auth-keys")}
          >
            <div className="flex items-center gap-x-3">
              <FileKey2 className="w-4" />
              Create auth key
            </div>
          </MenuItem>
          <MenuItem disabled={!canDecide} onClick={() => setIsApproveOpen(true)}>
            <div className="flex items-center gap-x-3">
              <ShieldCheck className="w-4" />
              Approve authentication request
            </div>
          </MenuItem>
          <MenuItem disabled={!canDecide} onClick={() => setIsRejectOpen(true)}>
            <div className="flex items-center gap-x-3">
              <ShieldX className="w-4" />
              Reject authentication request
            </div>
          </MenuItem>
        </MenuContent>
      </Menu>
    </>
  );
}
