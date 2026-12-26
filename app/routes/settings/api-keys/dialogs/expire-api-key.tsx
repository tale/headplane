import ActionDialog from "~/components/action-dialog";
import { RemoveButton } from "~/components/section";

interface ExpireApiKeyProps {
  prefix: string;
}

export default function ExpireApiKey({ prefix }: ExpireApiKeyProps) {
  return (
    <ActionDialog
      description={`The key ${prefix} stops working right away.`}
      fields={{ prefix }}
      intent="expire"
      isDestructive
      submitLabel="Expire key"
      title="Expire this API key?"
      trigger={<RemoveButton>Expire</RemoveButton>}
    />
  );
}
