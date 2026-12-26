import ActionDialog from "~/components/action-dialog";
import { RemoveButton } from "~/components/section";
import type { PreAuthKey, User } from "~/types";

interface DeleteAuthKeyProps {
  authKey: PreAuthKey;
  user: User | null;
}

export default function DeleteAuthKey({ authKey, user }: DeleteAuthKeyProps) {
  return (
    <ActionDialog
      description="The key is removed from Headscale for good. Machines that already joined with it stay registered."
      fields={{ key_id: authKey.id, user_id: user?.id ?? "" }}
      intent="delete"
      isDestructive
      submitLabel="Delete key"
      title="Delete this auth key?"
      trigger={<RemoveButton>Delete</RemoveButton>}
    />
  );
}
