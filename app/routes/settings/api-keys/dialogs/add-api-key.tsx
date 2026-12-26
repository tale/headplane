import { Plus } from "lucide-react";

import ActionDialog from "~/components/action-dialog";
import Button from "~/components/button";
import CodeBlock from "~/components/code-block";
import { DialogDescription, DialogTitle } from "~/components/dialog";
import NumberInput from "~/components/number-input";

export default function AddApiKey() {
  return (
    <ActionDialog
      description="Scripts and tools use the key to call the Headscale API."
      intent="create"
      submitLabel="Create key"
      success={({ key }) => (
        <>
          <DialogTitle>API key created</DialogTitle>
          <DialogDescription>Copy the key now. It won&apos;t be shown again.</DialogDescription>
          <CodeBlock>{key}</CodeBlock>
        </>
      )}
      title="Create API key"
      trigger={
        <Button variant="primary">
          <Plus className="size-3.5" />
          Create key
        </Button>
      }
    >
      <NumberInput
        defaultValue={90}
        label="Expires after (days)"
        max={365_000}
        min={1}
        name="expiry"
        required
      />
    </ActionDialog>
  );
}
