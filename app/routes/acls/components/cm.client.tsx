import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import * as shopify from "@shopify/lang-jsonc";
import CodeMirror, { EditorSelection, EditorView } from "@uiw/react-codemirror";
import { BookCopy, Braces, CircleCheck, CircleDashed, CircleX } from "lucide-react";
import { useEffect, useRef } from "react";
import Merge from "react-codemirror-merge";
import { ErrorBoundary } from "react-error-boundary";

import Button from "~/components/button";
import { formatPolicy, parsePolicy } from "~/utils/acl-policy";
import cn from "~/utils/cn";

import { headplaneTheme } from "./theme";

interface EditorProps {
  isDisabled?: boolean;
  value: string;
  onChange: (value: string) => void;
  /** Character range to reveal and select, e.g. the rule the map jumped from. */
  highlight?: { start: number; end: number } | undefined;
  /**
   * Identifies the jump, not the range. The range is rescanned from the live
   * buffer on every keystroke, so keying off it would re-impose the selection
   * while you type.
   */
  highlightKey?: string;
}

export function Editor(props: EditorProps) {
  const isEmpty = props.value.trim().length === 0;
  const parsed = parsePolicy(props.value);
  const status = !parsed.ok
    ? { Icon: CircleX, label: parsed.error, className: "text-bad" }
    : isEmpty
      ? { Icon: CircleDashed, label: "No policy yet", className: "text-muted" }
      : { Icon: CircleCheck, label: "Valid HuJSON", className: "text-ok" };

  const viewRef = useRef<EditorView | null>(null);
  // Read at apply time rather than captured by the effect, so applying once
  // still uses the current range.
  const highlightRef = useRef(props.highlight);
  highlightRef.current = props.highlight;
  const appliedRef = useRef<string | undefined>(undefined);

  // Revealing is a ONE-SHOT action per jump. It used to re-run whenever the
  // computed range changed, which meant every edit re-selected and refocused
  // mid-keystroke — deleting the highlighted token would fight the controlled
  // value sync and appear to paste text back in.
  const applyOnce = (view: EditorView) => {
    if (appliedRef.current === props.highlightKey) return;
    appliedRef.current = props.highlightKey;
    reveal(view, highlightRef.current);
  };

  // Applied from two places because the order is not guaranteed: switching
  // tabs remounts the editor, so the view may only exist by the time
  // onCreateEditor fires — but on a second jump the view is already there and
  // only this effect runs.
  useEffect(() => {
    if (viewRef.current) applyOnce(viewRef.current);
  }, [props.highlightKey]);

  return (
    <div className="text-sm">
      <ErrorBoundary
        fallback={
          <div className="flex flex-col items-center gap-2.5 py-8">
            <CircleX />
            <p className="text-lg font-semibold">Failed to load the editor.</p>
          </div>
        }
      >
        <div className="border-line bg-surface flex items-center justify-between gap-4 border-b px-3 py-2">
          <div role="status" className={cn("flex min-w-0 items-center gap-2", status.className)}>
            <status.Icon className="size-4 shrink-0" />
            <span className="truncate">{status.label}</span>
          </div>
          <Button
            disabled={props.isDisabled || isEmpty || !parsed.ok}
            onClick={() => {
              const result = formatPolicy(props.value);
              if (result.ok) props.onChange(result.value);
            }}
            size="sm"
            type="button"
          >
            <Braces className="size-4" />
            Format
          </Button>
        </div>
        <CodeMirror
          editable={!props.isDisabled}
          extensions={editorExtensions}
          minHeight="24rem"
          maxHeight="var(--height-editor)"
          onChange={props.onChange}
          onCreateEditor={(view) => {
            viewRef.current = view;
            applyOnce(view);
          }}
          readOnly={props.isDisabled}
          theme={headplaneTheme}
          value={props.value}
        />
      </ErrorBoundary>
    </div>
  );
}

const policyLinter = linter((view): Diagnostic[] => {
  const parsed = parsePolicy(view.state.doc.toString());
  if (parsed.ok) return [];

  return parsed.diagnostics.map((diagnostic) => ({
    ...diagnostic,
    severity: "error",
    source: "HuJSON",
  }));
});

/**
 * Select a range and scroll it into view. Positions come from a scan of the
 * live editor buffer, but the document can still have moved on, so anything
 * out of bounds is ignored rather than throwing inside a dispatch.
 */
function reveal(view: EditorView, at?: { start: number; end: number }): void {
  if (!at) return;
  const { start, end } = at;
  if (start < 0 || end > view.state.doc.length || end <= start) return;

  const range = EditorSelection.range(start, end);
  view.dispatch({
    selection: range,
    effects: EditorView.scrollIntoView(range, { y: "center" }),
  });
  view.focus();
}
// Keep extensions and onChange stable: when either changes identity,
// react-codemirror reconfigures the editor and drops the search panel.
const editorExtensions = [shopify.jsonc(), policyLinter, lintGutter()];

interface DifferProps {
  left: string;
  right: string;
}

export function Differ(props: DifferProps) {
  return (
    <div className="text-sm">
      {props.left === props.right ? (
        <div className="flex flex-col items-center gap-2.5 py-8">
          <BookCopy />
          <p className="text-lg font-semibold">No changes</p>
        </div>
      ) : (
        <div className="h-editor">
          <ErrorBoundary
            fallback={
              <div className="flex flex-col items-center gap-2.5 py-8">
                <CircleX />
                <p className="text-lg font-semibold">Failed to load the editor.</p>
              </div>
            }
          >
            <Merge orientation="a-b" theme={headplaneTheme}>
              <Merge.Original extensions={[shopify.jsonc()]} readOnly value={props.left} />
              <Merge.Modified extensions={[shopify.jsonc()]} readOnly value={props.right} />
            </Merge>
          </ErrorBoundary>
        </div>
      )}
    </div>
  );
}
