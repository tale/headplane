import ActionDialog from "~/components/action-dialog";
import Callout from "~/components/callout";
import Code from "~/components/code";
import Link from "~/components/link";
import Section, { RemoveButton, Row, RowList } from "~/components/section";

import AddRecord from "../dialogs/add-record";
import { useReorder } from "./reorder";

interface Props {
  records: { name: string; type: "A" | string; value: string }[];
  hasRecordsFile: boolean;
  isDisabled: boolean;
  isReadOnly: boolean;
}

export default function ManageRecords({ records, hasRecordsFile, isDisabled, isReadOnly }: Props) {
  const isLocked = isDisabled || isReadOnly;
  const reorder = useReorder<Props["records"][number]>("move_record", {
    fields: (record) => ({ name: record.name, type: record.type, value: record.value }),
    label: (record) => `${record.name} (${record.type}, ${record.value})`,
  });
  const ordered = reorder.order(records);

  const conflicts = new Set(
    ordered
      .filter((a) =>
        ordered.some((b) => a.name === b.name && a.type === b.type && a.value !== b.value),
      )
      .map((record) => `${record.name} (${record.type})`),
  );

  return (
    <Section
      action={isLocked ? undefined : <AddRecord />}
      description={
        <>
          Point a name at an address for every device on the tailnet. Headscale supports A and AAAA
          records.{" "}
          <Link external styled to="https://headscale.net/stable/ref/dns">
            Docs
          </Link>
          {!isDisabled && isReadOnly && hasRecordsFile && (
            <>
              {" "}
              To edit records here, give Headplane write access to the file at{" "}
              <Code>dns.extra_records_path</Code>.
            </>
          )}
          {!isDisabled && isReadOnly && !hasRecordsFile && (
            <>
              {" "}
              To edit records here, move them from <Code>dns.extra_records</Code> into a JSON file
              set as <Code>dns.extra_records_path</Code>.
            </>
          )}
        </>
      }
      title="DNS records"
    >
      {reorder.error && (
        <Callout className="mb-3" variant="error">
          {reorder.error}
        </Callout>
      )}
      {conflicts.size > 0 && (
        <Callout className="mb-4" title="Conflicting records" variant="warning">
          <p>These names have multiple addresses, but devices only resolve one.</p>
          <ul className="mt-1 font-mono text-xs">
            {[...conflicts].map((conflict) => (
              <li className="break-all" key={conflict}>
                {conflict}
              </li>
            ))}
          </ul>
        </Callout>
      )}
      {records.length === 0 ? (
        <p className="text-muted py-2.5 text-sm">No DNS records</p>
      ) : (
        <RowList>
          {ordered.map((record, index) => (
            <Row
              action={
                <div className="flex items-center gap-1">
                  {!isLocked && ordered.length > 1 && reorder.controls(ordered, index)}
                  <ActionDialog
                    description={`Devices stop resolving this name to ${record.value}.`}
                    fields={{ name: record.name, type: record.type, value: record.value }}
                    intent="remove_record"
                    isDestructive
                    submitLabel="Remove"
                    title={`Remove the ${record.type} record for ${record.name}?`}
                    trigger={<RemoveButton disabled={isLocked} />}
                  />
                </div>
              }
              className="group/row"
              key={`${record.name}-${record.type}-${record.value}`}
            >
              <span className="grid grid-cols-1 gap-x-4 font-mono text-xs sm:grid-cols-2">
                <span className="break-all">{record.name}</span>
                <span className="break-all">
                  <span className="text-muted mr-2 inline-block w-8">{record.type}</span>
                  {record.value}
                </span>
              </span>
            </Row>
          ))}
        </RowList>
      )}
    </Section>
  );
}
