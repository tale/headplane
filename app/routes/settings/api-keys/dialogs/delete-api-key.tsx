import ActionDialog from "~/components/action-dialog";
import { RemoveButton } from "~/components/section";

interface DeleteApiKeyProps {
  prefix: string;
}

export default function DeleteApiKey({ prefix }: DeleteApiKeyProps) {
  return (
    <ActionDialog
      description={`The key ${prefix} is removed from Headscale for good.`}
      fields={{ prefix }}
      intent="delete"
      isDestructive
      submitLabel="Delete key"
      title="Delete this API key?"
      trigger={<RemoveButton>Delete</RemoveButton>}
    />
  );
}
