// Source positions for ACL rules, so the UI can jump from a rule back to the
// text that declares it.

import { findNodeAtLocation, parseTree } from "jsonc-parser";

import type { RuleSection } from "./model";

export interface RuleRange {
  /** Matches AclRule.index — position in the source array, skipped rules included. */
  index: number;
  /** Offsets into the original text, suitable for a CodeMirror selection. */
  start: number;
  end: number;
}

/** Offsets of every element of a top-level rule array; empty when there is none. */
export function locateRules(policyText: string, section: RuleSection = "acls"): RuleRange[] {
  const tree = parseTree(policyText, [], { allowTrailingComma: true });
  const list = tree ? findNodeAtLocation(tree, [section]) : undefined;
  if (list?.type !== "array") return [];

  return (list.children ?? []).map((child, index) => ({
    index,
    start: child.offset,
    end: child.offset + child.length,
  }));
}

/**
 * Narrow a rule's range down to one token inside it — the alias a warning is
 * actually about, rather than the whole block around it.
 *
 * The quoted form is tried first so that a token like `bob` cannot match
 * inside `bobcat`. The bare form is the fallback, because a dst alias such as
 * `tag:web` is written `"tag:web:80"` in the source and never appears quoted
 * on its own. Returns null when the token cannot be found, so callers can fall
 * back to highlighting the rule.
 */
export function locateRuleToken(
  policyText: string,
  rule: RuleRange,
  token: string,
): RuleRange | null {
  if (token.length === 0) return null;
  const haystack = policyText.slice(rule.start, rule.end);

  const quoted = haystack.indexOf(`"${token}"`);
  if (quoted !== -1) {
    const start = rule.start + quoted + 1; // skip the opening quote
    return { index: rule.index, start, end: start + token.length };
  }

  const bare = haystack.indexOf(token);
  if (bare === -1) return null;
  return { index: rule.index, start: rule.start + bare, end: rule.start + bare + token.length };
}
