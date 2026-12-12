import { Computer, FileKey2, Inbox, Plus, ShieldCheck, ShieldX } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";

import ActionDialog from "~/components/action-dialog";
import Button from "~/components/button";
import CodeBlock from "~/components/code-block";
import {
  Dialog,
  DialogActions,
  DialogClose,
  DialogDescription,
  DialogTitle,
} from "~/components/dialog";
import Input from "~/components/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "~/components/menu";
import Select from "~/components/select";
import type { User } from "~/types";
import {
  classifyWaitingRequest,
  normalizeRegistrationKey,
  normalizeSshCheckId,
} from "~/utils/register-key";
import { getUserDisplayName, sortUsersByDisplayName } from "~/utils/user";

export interface NewMachineProps {
  server: string;
  users: User[];
  isDisabled?: boolean;
  disabledKeys?: string[];
  /**
   * A waiting SSH check to review (`?ssh_check=` in the page's URL), which
   * opens the approval dialog with it filled in.
   */
  sshCheckId?: string;
  /** Called when the approval or rejection dialog closes. */
  onSshCheckClosed?: () => void;
}

function validateSshCheck(value: unknown) {
  return normalizeSshCheckId(String(value ?? ""))
    ? null
    : "Paste the hskey-authreq-... ID or the /auth/ link the SSH client printed. A /register/ link is a machine waiting to register: use Register machine key.";
}

export default function NewMachine(data: NewMachineProps) {
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const canDecide = !data.disabledKeys?.includes("ssh-check");
  const [isApproveOpen, setIsApproveOpen] = useState(Boolean(data.sshCheckId) && canDecide);
  const [isRejectOpen, setIsRejectOpen] = useState(false);
  // What the dialogs start with: from the review step, or the page's ?ssh_check=.
  const [registerKey, setRegisterKey] = useState<string>();
  const [checkId, setCheckId] = useState(data.sshCheckId);
  const [isReviewOpen, setIsReviewOpen] = useState(false);
  const [reviewText, setReviewText] = useState("");
  const review = classifyWaitingRequest(reviewText);

  // Closed this way, the review dialog does not call its onOpenChange (Base UI
  // only does for closes the person makes): the paste is cleared here.
  function openRegister(key: string) {
    setRegisterKey(key);
    setReviewText("");
    setIsReviewOpen(false);
    setIsRegisterOpen(true);
  }

  function openCheck(id: string, reject: boolean) {
    setCheckId(id);
    setReviewText("");
    setIsReviewOpen(false);
    if (reject) {
      setIsRejectOpen(true);
    } else {
      setIsApproveOpen(true);
    }
  }

  function onDecisionOpenChange(setOpen: (open: boolean) => void) {
    return (open: boolean) => {
      setOpen(open);
      if (!open) {
        // A reviewed or linked ID is for that one opening, not the next.
        setCheckId(undefined);
        data.onSshCheckClosed?.();
      }
    };
  }
  const navigate = useNavigate();

  return (
    <>
      <ActionDialog
        description="Run this on the device, then paste the key it prints."
        intent="register"
        onOpenChange={(open) => {
          setIsRegisterOpen(open);
          if (!open) {
            setRegisterKey(undefined);
          }
        }}
        open={isRegisterOpen}
        submitLabel="Register"
        title="Register a machine"
      >
        <CodeBlock>{`tailscale up --login-server=${data.server}`}</CodeBlock>
        <Input
          defaultValue={registerKey}
          description="The registration URL or the full hskey-authreq-... key."
          key={registerKey}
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
        description="An SSH session to a machine whose access rule uses check waits until it is approved. Approving lets that client in for the rule's check period."
        intent="approve_ssh_check"
        onOpenChange={onDecisionOpenChange(setIsApproveOpen)}
        open={isApproveOpen}
        submitLabel="Approve"
        title="Approve an SSH check"
      >
        <Input
          defaultValue={checkId}
          description="The hskey-authreq-... ID, or the /auth/ link the SSH client printed."
          key={checkId}
          label="SSH check"
          name="auth_id"
          placeholder="hskey-authreq-XXXXXXXXXXXXXXXXXXXXXXXX"
          required
          validate={validateSshCheck}
        />
      </ActionDialog>
      <ActionDialog
        description="The waiting SSH session is refused and does not proceed."
        intent="reject_ssh_check"
        isDestructive
        onOpenChange={onDecisionOpenChange(setIsRejectOpen)}
        open={isRejectOpen}
        submitLabel="Reject"
        title="Reject an SSH check"
      >
        <Input
          defaultValue={checkId}
          description="The hskey-authreq-... ID, or the /auth/ link the SSH client printed."
          key={checkId}
          label="SSH check"
          name="auth_id"
          placeholder="hskey-authreq-XXXXXXXXXXXXXXXXXXXXXXXX"
          required
          validate={validateSshCheck}
        />
      </ActionDialog>
      <Dialog
        onOpenChange={(open) => {
          setIsReviewOpen(open);
          if (!open) {
            setReviewText("");
          }
        }}
        open={isReviewOpen}
      >
        <DialogTitle>Review a waiting request</DialogTitle>
        <DialogDescription>
          Paste the link or the hskey-authreq-... ID a device printed: a machine waiting to
          register, or an SSH session waiting on a check rule.
        </DialogDescription>
        <Input
          label="Link or ID"
          onChange={setReviewText}
          placeholder="https://headscale.example.com/register/hskey-authreq-..."
          value={reviewText}
        />
        {reviewText.trim() !== "" && (
          <p className="text-muted text-sm">
            {review === null
              ? "That is no waiting request's link or ID."
              : review.kind === "register"
                ? "A machine waiting to register: register it to an owner."
                : review.kind === "ssh-check"
                  ? "An SSH session waiting on a check rule: approve or reject it."
                  : "The ID alone could be either: say which it is."}
          </p>
        )}
        <DialogActions>
          <DialogClose render={<Button variant="secondary">Cancel</Button>} />
          {review?.kind === "register" && (
            <Button onClick={() => openRegister(review.key)}>Register</Button>
          )}
          {review?.kind === "either" && (
            <Button variant="secondary" onClick={() => openRegister(review.id)}>
              It's a machine
            </Button>
          )}
          {(review?.kind === "ssh-check" || review?.kind === "either") && canDecide && (
            <>
              <Button variant="danger" onClick={() => openCheck(review.id, true)}>
                Reject SSH check
              </Button>
              <Button onClick={() => openCheck(review.id, false)}>Approve SSH check</Button>
            </>
          )}
        </DialogActions>
      </Dialog>
      <Menu disabled={data.isDisabled}>
        <MenuTrigger className="bg-ink text-ink-fg hover:bg-ink/90 h-8 gap-1.5 rounded-md px-3 text-sm font-medium">
          <Plus className="size-3.5" />
          Add machine
        </MenuTrigger>
        <MenuContent>
          <MenuItem
            onClick={() => {
              setReviewText("");
              setIsReviewOpen(true);
            }}
          >
            <div className="flex items-center gap-x-3">
              <Inbox className="w-4" />
              Review a waiting request
            </div>
          </MenuItem>
          <MenuItem
            disabled={data.disabledKeys?.includes("register")}
            onClick={() => {
              setRegisterKey(undefined);
              setIsRegisterOpen(true);
            }}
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
          <MenuItem
            disabled={!canDecide}
            onClick={() => {
              setCheckId(undefined);
              setIsApproveOpen(true);
            }}
          >
            <div className="flex items-center gap-x-3">
              <ShieldCheck className="w-4" />
              Approve SSH check
            </div>
          </MenuItem>
          <MenuItem
            disabled={!canDecide}
            onClick={() => {
              setCheckId(undefined);
              setIsRejectOpen(true);
            }}
          >
            <div className="flex items-center gap-x-3">
              <ShieldX className="w-4" />
              Reject SSH check
            </div>
          </MenuItem>
        </MenuContent>
      </Menu>
    </>
  );
}
