import {
  applyEdits,
  createScanner,
  type Edit,
  format as formatJson,
  getNodeValue,
  type Node,
  parseTree,
  printParseErrorCode,
  type ParseError,
  SyntaxKind,
} from "jsonc-parser";

import { scanHuJson } from "~/utils/node-info";

// A structured view over the Headscale ACL policy (HuJSON), which Headscale
// stores as an opaque string. What Headplane does not model is kept in `extra`.

// `action` is kept verbatim: rewriting an unknown action into `accept` would
// turn a rule we do not understand into one that allows traffic.
export interface AclRule {
  action: string;
  src: string[];
  dst: string[];
  proto?: string;
  extra: Record<string, unknown>;
}

export interface SshRule {
  action: string;
  src: string[];
  dst: string[];
  users: string[];
  checkPeriod?: string;
  extra: Record<string, unknown>;
}

// Ports and protocols live in `ip`, so `dst` carries no port spec. `app`
// capabilities are kept in `extra`.
export interface Grant {
  src: string[];
  dst: string[];
  ip: string[];
  // Tags of the subnet routers the traffic must go through.
  via: string[];
  extra: Record<string, unknown>;
}

export interface AutoApprovers {
  routes: Record<string, string[]>;
  exitNode: string[];
  extra: Record<string, unknown>;
}

// The SSH actions the editor offers; anything else is kept and shown as-is.
export const KNOWN_SSH_ACTIONS = ["accept", "check"];

export interface Policy {
  groups: Record<string, string[]>;
  tagOwners: Record<string, string[]>;
  hosts: Record<string, string>;
  acls: AclRule[];
  ssh: SshRule[];
  grants: Grant[];
  autoApprovers: AutoApprovers;
  // Top-level keys Headplane does not model (nodeAttrs, tests, ...)
  extra: Record<string, unknown>;
  // The order the top-level keys appeared in, so serializing keeps it.
  keyOrder: string[];
}

// `error` is the first problem with its location, `diagnostics` every problem
// as a range for the editor to mark.
type ParseFailure = { ok: false; error: string; diagnostics: PolicyDiagnostic[] };

export type ParseResult = { ok: true; policy: Policy; hasComments: boolean } | ParseFailure;

export type FormatResult = { ok: true; value: string } | { ok: false; error: string };

export interface PolicyDiagnostic {
  from: number;
  to: number;
  message: string;
}

export const EMPTY_POLICY: Policy = {
  groups: {},
  tagOwners: {},
  hosts: {},
  acls: [],
  ssh: [],
  grants: [],
  autoApprovers: { routes: {}, exitNode: [], extra: {} },
  extra: {},
  keyOrder: [],
};

const KNOWN_KEYS = ["groups", "tagOwners", "hosts", "acls", "ssh", "grants", "autoApprovers"];

export function parsePolicy(raw: string): ParseResult {
  if (raw.trim().length === 0) {
    return { ok: true, policy: structuredClone(EMPTY_POLICY), hasComments: false };
  }

  const result = parseHuJson(raw);
  if (!result.ok) return result;

  return { ok: true, hasComments: result.hasComments, policy: policyFromRecord(result.parsed) };
}

function policyFromRecord(record: Record<string, unknown>): Policy {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!KNOWN_KEYS.includes(key)) {
      extra[key] = value;
    }
  }

  return {
    groups: toStringListMap(record.groups),
    tagOwners: toStringListMap(record.tagOwners),
    hosts: toStringMap(record.hosts),
    acls: toAclRules(record.acls),
    ssh: toSshRules(record.ssh),
    grants: toGrants(record.grants),
    autoApprovers: toAutoApprovers(record.autoApprovers),
    extra,
    keyOrder: Object.keys(record),
  };
}

export function formatPolicy(raw: string): FormatResult {
  if (raw.trim().length === 0) {
    return { ok: false, error: "The policy is empty" };
  }

  const result = parseHuJson(raw);
  if (!result.ok) return result;

  // Line breaks are kept: a hand-written policy groups rules with blank lines
  // and keeps short arrays inline, and reflowing would throw both away.
  const edits = formatJson(raw, undefined, {
    eol: "\n",
    insertFinalNewline: true,
    insertSpaces: true,
    keepLines: true,
    tabSize: 2,
  });
  return { ok: true, value: trimBracketPadding(applyEdits(raw, edits)) };
}

// The formatter writes single-line arrays as `[ "a" ]`, policies use `["a"]`.
function trimBracketPadding(text: string): string {
  const tokens: { kind: SyntaxKind; offset: number; length: number }[] = [];
  const scanner = createScanner(text, false);
  for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
    tokens.push({ kind, offset: scanner.getTokenOffset(), length: scanner.getTokenLength() });
  }

  const isCode = (kind: SyntaxKind) =>
    kind !== SyntaxKind.LineBreakTrivia &&
    kind !== SyntaxKind.LineCommentTrivia &&
    kind !== SyntaxKind.BlockCommentTrivia;

  const edits: Edit[] = [];
  for (let i = 1; i < tokens.length - 1; i++) {
    const [before, space, after] = [tokens[i - 1], tokens[i], tokens[i + 1]];
    if (space.kind !== SyntaxKind.Trivia) continue;

    const isAfterOpen = before.kind === SyntaxKind.OpenBracketToken && isCode(after.kind);
    const isBeforeClose = after.kind === SyntaxKind.CloseBracketToken && isCode(before.kind);
    if (isAfterOpen || isBeforeClose) {
      edits.push({ offset: space.offset, length: space.length, content: "" });
    }
  }

  return applyEdits(text, edits);
}

type HuJsonResult =
  | { ok: true; tree: Node; parsed: Record<string, unknown>; hasComments: boolean }
  | ParseFailure;

function parseHuJson(raw: string): HuJsonResult {
  const errors: ParseError[] = [];
  const tree = parseTree(raw, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    const first = errors[0];
    return {
      ok: false,
      error: withLocation(raw, humanizeParseError(first), first.offset),
      diagnostics: errors.map((error) => ({
        from: error.offset,
        to: Math.min(raw.length, error.offset + Math.max(1, error.length)),
        message: humanizeParseError(error),
      })),
    };
  }

  if (tree?.type !== "object") {
    const message = "The policy must be a JSON object";
    return { ok: false, error: message, diagnostics: [{ from: 0, to: raw.length, message }] };
  }

  return {
    ok: true,
    tree,
    parsed: getNodeValue(tree) as Record<string, unknown>,
    hasComments: scanHuJson(raw).hasComments,
  };
}

function humanizeParseError(error: ParseError): string {
  return printParseErrorCode(error.error).replace(
    /([a-z])([A-Z])/g,
    (_, last, next) => `${last} ${next.toLowerCase()}`,
  );
}

function withLocation(raw: string, message: string, offset: number): string {
  const before = raw.slice(0, offset);
  const line = before.split(/\r\n|\r|\n/).length;
  const lastLineBreak = Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r"));
  const column = offset - lastLineBreak;
  return `${message} at line ${line}, column ${column}`;
}

export function serializePolicy(policy: Policy): string {
  return `${format(policySections(policy), "")}\n`;
}

function policySections(policy: Policy): Record<string, unknown> {
  const sections: Record<string, unknown> = {};

  // Insertion order is preserved so an edit does not reshuffle the rest.
  if (Object.keys(policy.groups).length > 0) sections.groups = policy.groups;
  if (Object.keys(policy.tagOwners).length > 0) sections.tagOwners = policy.tagOwners;
  if (Object.keys(policy.hosts).length > 0) sections.hosts = policy.hosts;
  if (policy.acls.length > 0) sections.acls = policy.acls.map(compactAclRule);
  if (policy.ssh.length > 0) sections.ssh = policy.ssh.map(compactSshRule);
  if (policy.grants.length > 0) sections.grants = policy.grants.map(compactGrant);
  const autoApprovers = compactAutoApprovers(policy.autoApprovers);
  if (Object.keys(autoApprovers).length > 0) sections.autoApprovers = autoApprovers;
  for (const [key, value] of Object.entries(policy.extra)) {
    sections[key] = value;
  }

  const out: Record<string, unknown> = {};
  for (const key of policy.keyOrder) {
    if (key in sections) {
      out[key] = sections[key];
    }
  }
  // Sections that did not exist before are appended.
  for (const [key, value] of Object.entries(sections)) {
    if (!(key in out)) {
      out[key] = value;
    }
  }

  return out;
}

// MARK: Source-preserving edits

const ACCESS_CONTROL_KEYS = ["acls", "grants"] as const;

const startsWithLineBreak = (text: string) => text.startsWith("\n") || text.startsWith("\r");

export function patchPolicy(raw: string, next: Policy, previous?: Policy): string {
  const source = parseHuJson(raw);
  const expected = serializePolicy(next);
  if (!source.ok) return expected;

  const { tree } = source;
  const eol = raw.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const unit = detectIndentUnit(raw, tree);
  // Compare the editor's normalized values, not the literal JSON. A missing
  // default or a single string in place of a list isn't an edit.
  const before = policySections(policyFromRecord(source.parsed));
  let nextSections = policySections(next);
  const preservedAccessKeys: string[] = [];
  for (const key of ACCESS_CONTROL_KEYS) {
    if (Array.isArray(source.parsed[key]) && !(key in nextSections)) {
      preservedAccessKeys.push(key);
      if (source.parsed[key].length === 0) {
        before[key] = [];
      }
    }
  }
  if (preservedAccessKeys.length > 0) {
    const withEmpty: Record<string, unknown> = { ...nextSections };
    for (const key of preservedAccessKeys) {
      withEmpty[key] = [];
    }
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(source.parsed)) {
      if (Object.hasOwn(withEmpty, key)) {
        ordered[key] = withEmpty[key];
      }
    }
    for (const [key, value] of Object.entries(withEmpty)) {
      if (!Object.hasOwn(ordered, key)) {
        ordered[key] = value;
      }
    }
    nextSections = ordered;
  }
  const fallback = preservedAccessKeys.length > 0 ? `${format(nextSections, "")}\n` : expected;
  const body = patchContainer(tree, before, nextSections, "");
  const patched = raw.slice(0, tree.offset) + body + raw.slice(tree.offset + tree.length);
  const reparsed = parseHuJson(patched);
  const accessKeysPreserved =
    reparsed.ok &&
    ACCESS_CONTROL_KEYS.every(
      (key) => !Array.isArray(source.parsed[key]) || Array.isArray(reparsed.parsed[key]),
    );
  return reparsed.ok &&
    accessKeysPreserved &&
    serializePolicy(policyFromRecord(reparsed.parsed)) === expected
    ? patched
    : fallback;

  // Build from disjoint source slices. Offsets always refer to the original
  // document, even when several nested collections change in one save.
  function patchContainer(
    node: Node,
    old: unknown,
    target: Record<string, unknown> | unknown[],
    indent: string,
    prevItems?: unknown[],
    nextItems?: unknown[],
  ): string {
    const children = node.children ?? [];
    const end = node.offset + node.length - 1;
    const contents = raw.slice(node.offset + 1, end);
    const hasTargets = Object.keys(target).length > 0;
    if (!children.length && !contents.trim() && hasTargets) {
      return format(target, indent, false, unit).replaceAll("\n", eol);
    }
    const multiline = contents.includes("\n") || contents.includes("\r");
    const containerIndent = lineIndentOf(raw, end) ?? indent;
    const siblingIndent = findSiblingIndent(raw, children);
    const inner = siblingIndent ?? indent + unit;
    const array = Array.isArray(target);
    const render = (value: unknown) => format(value, inner, array, unit).replaceAll("\n", eol);

    const emptyWithComments = children.length === 0 && contents.trim().length > 0;
    const openingInfo = openingTrivia(
      raw,
      node.offset + 1,
      children[0]?.offset ?? end,
      emptyWithComments,
    );
    const promoteToMultiline = emptyWithComments && !multiline && hasTargets;
    const effectiveMultiline = multiline || promoteToMultiline;
    let opening = raw.slice(node.offset + 1, node.offset + 1 + openingInfo.length);
    let cursor = node.offset + 1 + openingInfo.length;

    const entries = children.map((child, i) => {
      const leading = raw.slice(cursor, child.offset);
      const stop = child.offset + child.length;
      const gap = raw.slice(stop, children[i + 1]?.offset ?? end);
      const suffix = entrySuffix(gap, i === children.length - 1);
      cursor = stop + suffix.length;
      return { child, leading, ...suffix };
    });
    const lastEntry = entries.at(-1);
    const trailingComma = lastEntry?.comma ?? false;
    const closing = raw.slice(cursor, end);
    const changes = array
      ? matchEntries(Array.isArray(old) ? old : [], target, prevItems, nextItems)
      : matchProperties(raw, node, isRecord(old) ? old : {}, target, node === tree);

    // Comments that sat between the last entry and a standalone trailing comma
    // are container trivia (see entrySuffix), so they stay whatever happens to it.
    const effectiveClosing = lastEntry ? lastEntry.detachedClosing + closing : closing;

    if (changes.length === 0 && openingInfo.length === 0 && effectiveClosing.trim().length === 0) {
      return array ? "[]" : "{}";
    }

    if (emptyWithComments && openingInfo.multilineHeader && changes.length > 0) {
      // Keep a blank line after an own-line header: it is what marks the comment as
      // the container's, not the first entry's, when the entry is later removed.
      opening += eol;
    } else if (
      !emptyWithComments &&
      changes.length === 0 &&
      openingInfo.multilineHeader &&
      startsWithLineBreak(effectiveClosing)
    ) {
      opening = opening.replace(/(?:\r\n|\r|\n)$/, "");
    }

    let result = raw[node.offset] + opening;
    let needsBreak =
      (openingInfo.lineComment && !opening.endsWith("\n") && !opening.endsWith("\r")) ||
      promoteToMultiline;
    for (const [i, { key, value, original, index }] of changes.entries()) {
      const entry = index === undefined ? undefined : entries[index];
      let leading = entry?.leading ?? (effectiveMultiline ? eol + inner : i ? " " : "");
      if (needsBreak && !startsWithLineBreak(leading)) {
        leading = eol + inner + leading.trimStart();
      }
      result += leading;
      if (!entry) {
        result += (array ? "" : `${JSON.stringify(key)}: `) + render(value);
      } else {
        const child = entry.child;
        const field = child.type === "property" ? (child.children?.[1] ?? child) : child;
        result += raw.slice(child.offset, field.offset);
        const isRootRuleList =
          !array && node === tree && (key === "acls" || key === "ssh" || key === "grants");
        const prevList: unknown[] | undefined = isRootRuleList ? previous?.[key] : undefined;
        const nextList: unknown[] | undefined = isRootRuleList ? next[key] : undefined;
        const refsReordered =
          prevList !== undefined &&
          nextList !== undefined &&
          prevList.length === nextList.length &&
          prevList.some((item, idx) => item !== nextList[idx] && prevList.includes(nextList[idx]));
        if (!refsReordered && JSON.stringify(original) === JSON.stringify(value)) {
          result += raw.slice(field.offset, field.offset + field.length);
        } else if (
          !array &&
          ((field.type === "object" && isRecord(value)) ||
            (field.type === "array" &&
              Array.isArray(value) &&
              (node === tree || key === "exitNode")))
        ) {
          result += patchContainer(field, original, value, inner, prevList, nextList);
        } else {
          result += render(value);
        }
      }
      result += entry?.beforeComma ?? "";
      if (i < changes.length - 1 || trailingComma) result += ",";
      result += entry?.inline ?? "";
      needsBreak = entry?.lineComment ?? false;
    }
    const standaloneLastComma = lastEntry?.standaloneComma ?? false;
    if (
      standaloneLastComma &&
      changes.length > 0 &&
      changes.at(-1)?.index !== entries.length - 1 &&
      hasComments(effectiveClosing) &&
      !startsWithLineBreak(effectiveClosing)
    ) {
      return result + eol + inner + effectiveClosing.trimStart() + raw[end];
    }
    if (needsBreak && !startsWithLineBreak(effectiveClosing)) {
      result += eol + containerIndent;
    }
    return result + effectiveClosing + raw[end];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function lineIndentOf(raw: string, offset: number): string | undefined {
  let lineStart = offset;
  while (lineStart > 0 && raw[lineStart - 1] !== "\n" && raw[lineStart - 1] !== "\r") {
    lineStart--;
  }
  const slice = raw.slice(lineStart, offset);
  return /^[\t ]*$/.test(slice) ? slice : undefined;
}

function findSiblingIndent(raw: string, children: Node[]): string | undefined {
  for (const child of children) {
    const indent = lineIndentOf(raw, child.offset);
    if (indent !== undefined) return indent;
  }
  return undefined;
}

function detectIndentUnit(raw: string, tree: Node): string {
  const queue: Node[] = [tree];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (node.type !== "object" && node.type !== "array") continue;
    const baseIndent =
      lineIndentOf(raw, node.offset) ?? lineIndentOf(raw, node.offset + node.length - 1) ?? "";
    for (const child of node.children ?? []) {
      const childIndent = lineIndentOf(raw, child.offset);
      if (
        childIndent !== undefined &&
        childIndent.startsWith(baseIndent) &&
        childIndent.length > baseIndent.length
      ) {
        return childIndent.slice(baseIndent.length);
      }
      if (child.type === "property" && child.children?.[1]) {
        queue.push(child.children[1]);
      } else if (child.type === "object" || child.type === "array") {
        queue.push(child);
      }
    }
  }
  return "  ";
}

function openingTrivia(
  raw: string,
  start: number,
  limit: number,
  empty: boolean,
): { length: number; lineComment: boolean; multilineHeader: boolean } {
  const scanner = createScanner(raw.slice(start, limit));
  if (empty) {
    let length = 0;
    let lineComment = false;
    let seenLineBreak = false;
    let multilineHeader = false;
    for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
      if (token === SyntaxKind.LineBreakTrivia) {
        seenLineBreak = true;
        continue;
      }
      if (token === SyntaxKind.Trivia) continue;
      if (token === SyntaxKind.LineCommentTrivia) {
        length = scanner.getPosition();
        lineComment = true;
        if (seenLineBreak) multilineHeader = true;
        continue;
      }
      if (token === SyntaxKind.BlockCommentTrivia) {
        length = scanner.getPosition();
        lineComment = false;
        if (seenLineBreak) multilineHeader = true;
        continue;
      }
      break;
    }
    return { length, lineComment, multilineHeader };
  }

  let hasOpeningLineBreak = false;
  let openingLineEnd = 0;
  let openingLineIsLineComment = false;
  let bestLength = 0;
  let bestLineComment = false;
  let bestMultilineHeader = false;
  let commentSeen = false;
  let lineBreakCount = 0;
  let firstBreakAfterComment = 0;

  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
    if (token === SyntaxKind.LineBreakTrivia) {
      if (!hasOpeningLineBreak) {
        hasOpeningLineBreak = true;
        if (openingLineEnd > 0) {
          bestLength = openingLineEnd;
          bestLineComment = openingLineIsLineComment;
        }
        commentSeen = false;
        lineBreakCount = 0;
      } else if (commentSeen) {
        lineBreakCount++;
        if (lineBreakCount === 1) {
          firstBreakAfterComment = scanner.getPosition();
        } else if (lineBreakCount >= 2) {
          bestLength = firstBreakAfterComment;
          bestLineComment = false;
          bestMultilineHeader = true;
        }
      }
      continue;
    }
    if (token === SyntaxKind.Trivia) continue;
    if (token === SyntaxKind.LineCommentTrivia || token === SyntaxKind.BlockCommentTrivia) {
      if (!hasOpeningLineBreak) {
        openingLineEnd = scanner.getPosition();
        openingLineIsLineComment = token === SyntaxKind.LineCommentTrivia;
      } else {
        commentSeen = true;
        lineBreakCount = 0;
      }
      continue;
    }
    break;
  }
  return {
    length: bestLength,
    lineComment: bestLineComment,
    multilineHeader: bestMultilineHeader,
  };
}

function hasComma(gap: string): boolean {
  const scanner = createScanner(gap);
  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
    if (token === SyntaxKind.CommaToken) return true;
  }
  return false;
}

function hasLineComment(text: string): boolean {
  const scanner = createScanner(text);
  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
    if (token === SyntaxKind.LineCommentTrivia) return true;
  }
  return false;
}

function hasComments(text: string): boolean {
  const scanner = createScanner(text);
  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
    if (token === SyntaxKind.LineCommentTrivia || token === SyntaxKind.BlockCommentTrivia) {
      return true;
    }
  }
  return false;
}

function hasLineBreakOnSameLine(rest: string): boolean {
  const scanner = createScanner(rest);
  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
    if (token === SyntaxKind.Trivia || token === SyntaxKind.BlockCommentTrivia) continue;
    return token === SyntaxKind.LineBreakTrivia || token === SyntaxKind.LineCommentTrivia;
  }
  return false;
}

// A comma and an inline comment travel with the preceding entry. Leave the
// following line (including any leading comments) for the next one.
function entrySuffix(gap: string, last: boolean) {
  const scanner = createScanner(gap);
  const trailingCommaAhead = last && hasComma(gap);
  let comma = -1;
  let length = 0;
  let lineComment = false;
  let seenLineBreak = false;
  let firstLineBreak = -1;
  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
    if (token === SyntaxKind.LineBreakTrivia) {
      if (comma >= 0 || (last && !trailingCommaAhead)) break;
      if (firstLineBreak < 0) firstLineBreak = scanner.getTokenOffset();
      seenLineBreak = true;
      continue;
    }
    if (token === SyntaxKind.Trivia) continue;
    if (token === SyntaxKind.BlockCommentTrivia && comma >= 0 && !last) {
      if (!hasLineBreakOnSameLine(gap.slice(scanner.getPosition()))) break;
    }
    if (token === SyntaxKind.CommaToken) {
      comma = scanner.getTokenOffset();
      lineComment = false;
      length = scanner.getPosition();
      if (seenLineBreak) break;
      continue;
    }
    if (token === SyntaxKind.LineCommentTrivia) lineComment = true;
    length = scanner.getPosition();
  }
  // A comment on its own line before a standalone trailing comma belongs to the
  // container, not to the last entry: move the comma up to the entry and hand the
  // rest of the gap (with the comma removed) back as closing trivia, so the
  // comment survives whatever happens to that entry, and keeps its line break.
  if (last && comma >= 0 && firstLineBreak >= 0 && hasComments(gap.slice(firstLineBreak, comma))) {
    const entryLine = gap.slice(0, firstLineBreak);
    return {
      length: gap.length,
      lineComment: hasLineComment(entryLine),
      comma: true,
      standaloneComma: true,
      detachedClosing: gap.slice(firstLineBreak, comma) + gap.slice(comma + 1),
      beforeComma: "",
      inline: entryLine,
    };
  }
  // Without an existing comma, insert one after a block comment but before
  // a line comment so it cannot be swallowed by the comment.
  const split = comma >= 0 ? comma : lineComment ? 0 : length;
  return {
    length,
    lineComment,
    comma: comma >= 0,
    standaloneComma: comma >= 0 && seenLineBreak,
    detachedClosing: "",
    beforeComma: gap.slice(0, split),
    inline: gap.slice(comma >= 0 ? comma + 1 : split, length),
  };
}

function hasRetainedAutoApproverChild(
  raw: string,
  child: Node | undefined,
  oldValue: unknown,
): boolean {
  const field = child?.type === "property" ? child.children?.[1] : undefined;
  if (field?.type !== "object" || !isRecord(oldValue)) return false;
  return (field.children ?? []).some((entry) => {
    const key = entry.children?.[0] ? String(entry.children[0].value) : "";
    return (
      (key !== "" && !Object.hasOwn(oldValue, key)) ||
      ((key === "routes" || key === "exitNode") && hasSurvivingContainerComments(raw, entry))
    );
  });
}

function hasSurvivingContainerComments(raw: string, child: Node | undefined): boolean {
  const field = child?.type === "property" ? child.children?.[1] : undefined;
  if (!field || (field.type !== "object" && field.type !== "array")) return false;
  const end = field.offset + field.length - 1;
  const children = field.children ?? [];
  const emptyWithComments =
    children.length === 0 && raw.slice(field.offset + 1, end).trim().length > 0;
  if (
    openingTrivia(raw, field.offset + 1, children[0]?.offset ?? end, emptyWithComments).length > 0
  ) {
    return true;
  }
  if (children.length > 0) {
    const last = children[children.length - 1];
    const lastStop = last.offset + last.length;
    const gap = raw.slice(lastStop, end);
    const suffix = entrySuffix(gap, true);
    if (
      suffix.detachedClosing.length > 0 ||
      hasComments(raw.slice(lastStop + suffix.length, end))
    ) {
      return true;
    }
  }
  return false;
}

function matchProperties(
  raw: string,
  node: Node,
  old: Record<string, unknown>,
  target: Record<string, unknown>,
  isRoot: boolean,
) {
  const children = node.children ?? [];
  const keys = children.map((child) => String(child.children?.[0].value));
  const positions = new Map(keys.map((key, i) => [key, i]));
  const order = Object.keys(target);
  // Auto approvers serialize in a fixed order regardless of their source order.
  // Keep the original order here, including when adding the other subsection.
  const isAutoApprovers = node.parent?.children?.[0].value === "autoApprovers";
  if (isAutoApprovers) {
    order.sort((a, b) => (positions.get(a) ?? keys.length) - (positions.get(b) ?? keys.length));
  }
  const retainedContainers = new Map<string, unknown[] | Record<string, unknown>>();
  // Sections absent in both normalized policies (e.g. an explicit empty ACL
  // list) must stay in the document, at their original positions.
  let position = 0;
  for (const [i, key] of keys.entries()) {
    if (!Object.hasOwn(target, key)) {
      if (Object.hasOwn(old, key)) {
        const keepAutoApprovers =
          isRoot &&
          key === "autoApprovers" &&
          hasRetainedAutoApproverChild(raw, children[i], old[key]);
        const isOptionalSection =
          (isRoot && KNOWN_KEYS.includes(key)) ||
          (isAutoApprovers && (key === "routes" || key === "exitNode"));
        if (
          keepAutoApprovers ||
          (isOptionalSection && hasSurvivingContainerComments(raw, children[i]))
        ) {
          const field = children[i]?.children?.[1];
          retainedContainers.set(key, field?.type === "array" ? [] : {});
          order.splice(position, 0, key);
          position++;
        }
        continue;
      }
      order.splice(position, 0, key);
    }
    position++;
  }
  return order.map((key) => ({
    key,
    original: old[key],
    value: retainedContainers.get(key) ?? target[key],
    index: positions.get(key),
  }));
}

// Match unchanged entries by object identity first (so deleting one of two
// identical rules preserves the surviving rule's comments), then by normalized
// value, consuming each occurrence only once.
function matchEntries(
  old: unknown[],
  target: unknown[],
  prevItems?: unknown[],
  nextItems?: unknown[],
) {
  const desired = target.map((value) => JSON.stringify(value));
  const matches = Array.from<number | undefined>({ length: target.length });
  const claimedOld = new Set<number>();

  if (
    prevItems &&
    nextItems &&
    prevItems.length === old.length &&
    nextItems.length === target.length
  ) {
    const prevIndex = new Map<object, number>();
    for (const [i, item] of prevItems.entries()) {
      if (item !== null && typeof item === "object" && !prevIndex.has(item)) {
        prevIndex.set(item, i);
      }
    }
    for (const [i, item] of nextItems.entries()) {
      if (item === null || typeof item !== "object") continue;
      const refIdx = prevIndex.get(item);
      if (refIdx !== undefined && !claimedOld.has(refIdx)) {
        matches[i] = refIdx;
        claimedOld.add(refIdx);
      }
    }
  }

  for (let i = 0; i < Math.min(old.length, target.length); i++) {
    if (matches[i] === undefined && !claimedOld.has(i) && JSON.stringify(old[i]) === desired[i]) {
      matches[i] = i;
      claimedOld.add(i);
    }
  }

  const slots = new Map<string, number[]>();
  for (let i = old.length - 1; i >= 0; i--) {
    if (claimedOld.has(i)) continue;
    const key = JSON.stringify(old[i]);
    const list = slots.get(key) ?? [];
    list.push(i);
    slots.set(key, list);
  }
  for (const [i, key] of desired.entries()) {
    if (matches[i] !== undefined) continue;
    const hit = slots.get(key)?.pop();
    if (hit !== undefined) {
      matches[i] = hit;
      claimedOld.add(hit);
    }
  }

  return matches.map((match, i) => {
    let index = match;
    if (index === undefined && i < old.length && !claimedOld.has(i)) {
      index = i;
      claimedOld.add(i);
    }
    return {
      key: String(i),
      index,
      original: index === undefined ? undefined : old[index],
      value: target[i],
    };
  });
}

// MARK: Catalog helpers

export function policySources(policy: Policy, users: string[]): string[] {
  return unique([
    "*",
    "autogroup:member",
    "autogroup:admin",
    ...Object.keys(policy.groups),
    ...Object.keys(policy.tagOwners),
    ...Object.keys(policy.hosts),
    ...users.map(asUserReference),
  ]);
}

// Destinations without their port spec; the rule editor appends it.
export function policyDestinations(policy: Policy, users: string[]): string[] {
  return unique([
    "*",
    "autogroup:internet",
    "autogroup:self",
    ...Object.keys(policy.groups),
    ...Object.keys(policy.tagOwners),
    ...Object.keys(policy.hosts),
    ...users.map(asUserReference),
  ]);
}

// Headscale references users as "name@" in policies.
export function asUserReference(user: string): string {
  return user.endsWith("@") ? user : `${user}@`;
}

// `*`, a single port, a range, or a comma separated list of either.
const PORT_SPEC = /^(\*|\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*)$/;

// Headscale splits a destination on its *last* colon, so `fd7a::1:22` is
// `fd7a::1` on port 22. The tail only counts as a port when what precedes it is
// a destination in its own right, which keeps `fd7a::1` (head `fd7a:`) intact.
export function hasPortSpec(destination: string): boolean {
  const lastColon = destination.lastIndexOf(":");
  if (lastColon <= 0 || lastColon === destination.length - 1) {
    return false;
  }

  if (!PORT_SPEC.test(destination.slice(lastColon + 1))) {
    return false;
  }

  return isCompleteDestination(destination.slice(0, lastColon));
}

const ALIAS_PREFIXES = ["tag:", "group:", "autogroup:"];

// Only a prefixed alias or an IPv6 address carries an inner colon.
function isCompleteDestination(value: string): boolean {
  if (value.length === 0 || value.endsWith(":")) {
    return false;
  }

  if (ALIAS_PREFIXES.some((prefix) => value.startsWith(prefix)) || !value.includes(":")) {
    return true;
  }

  // Headscale does not accept the bracketed form, but a hand-written policy
  // may use it and appending a port would only make it worse.
  if (value.startsWith("[") && value.endsWith("]")) {
    return isIpv6(value.slice(1, -1));
  }

  return isIpv6(value);
}

const IPV6_GROUP = /^[0-9a-fA-F]{1,4}$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

// Enough to tell an address or prefix apart from an alias, not a validator.
function isIpv6(value: string): boolean {
  const [address, prefixLength, ...rest] = value.split("/");
  if (rest.length > 0 || (prefixLength !== undefined && !/^\d{1,3}$/.test(prefixLength))) {
    return false;
  }

  const halves = address.split("::");
  if (halves.length > 2) {
    return false;
  }

  const groups = halves.flatMap((half) => (half.length === 0 ? [] : half.split(":")));
  if (groups.length === 0) {
    // The unspecified address, `::`.
    return halves.length === 2;
  }

  const last = groups[groups.length - 1];
  const head = IPV4.test(last) ? groups.slice(0, -1) : groups;
  if (!head.every((group) => IPV6_GROUP.test(group))) {
    return false;
  }

  // An embedded IPv4 tail fills the last two groups.
  const width = IPV4.test(last) ? head.length + 2 : groups.length;
  return halves.length === 2 ? width <= 7 : width === 8;
}

// Headscale rejects a destination without a port, so one gets `:*`.
export function withDefaultPort(destination: string): string {
  const trimmed = destination.trim();
  if (trimmed.length === 0 || hasPortSpec(trimmed)) {
    return trimmed;
  }

  return `${trimmed}:*`;
}

export function groupsForUser(policy: Policy, userName: string): string[] {
  const reference = asUserReference(userName);
  return Object.entries(policy.groups)
    .filter(([, members]) => members.includes(reference) || members.includes(userName))
    .map(([group]) => group)
    .sort();
}

export function setUserGroups(policy: Policy, userName: string, groups: string[]): Policy {
  const reference = asUserReference(userName);
  const next: Record<string, string[]> = {};

  for (const [group, members] of Object.entries(policy.groups)) {
    const isMember = members.includes(reference) || members.includes(userName);
    const shouldBeMember = groups.includes(group);

    if (isMember === shouldBeMember) {
      // Leave the member list untouched so the policy diff stays minimal.
      next[group] = members;
      continue;
    }

    next[group] = shouldBeMember
      ? [...members, reference]
      : members.filter((member) => member !== reference && member !== userName);
  }

  // Groups that don't exist yet are created with this user as the only member.
  for (const group of groups) {
    if (!(group in next)) {
      next[group] = [reference];
    }
  }

  return { ...policy, groups: next };
}

// MARK: Validation

export function isValidGroupName(name: string): boolean {
  return /^group:[a-z0-9][a-z0-9-]*$/.test(name);
}

export function isValidTagName(name: string): boolean {
  return /^tag:[a-z0-9][a-z0-9-]*$/.test(name);
}

export function isValidHostName(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(name);
}

export function isValidRoute(route: string): boolean {
  const [address, prefixLength, ...rest] = route.split("/");
  if (rest.length > 0 || prefixLength === undefined || !/^\d{1,3}$/.test(prefixLength)) {
    return false;
  }

  if (IPV4.test(address)) {
    return Number(prefixLength) <= 32 && address.split(".").every((octet) => Number(octet) <= 255);
  }

  return isIpv6(route) && Number(prefixLength) <= 128;
}

// MARK: Internals

function toStringListMap(value: unknown): Record<string, string[]> {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const out: Record<string, string[]> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = toStringList(entry);
  }
  return out;
}

function toStringMap(value: unknown): Record<string, string> {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") {
      out[key] = entry;
    }
  }
  return out;
}

function toStringList(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

const ACL_RULE_KEYS = ["action", "src", "dst", "proto"];
const SSH_RULE_KEYS = ["action", "src", "dst", "users", "checkPeriod"];
const GRANT_KEYS = ["src", "dst", "ip", "via"];
const AUTO_APPROVER_KEYS = ["routes", "exitNode"];

function toAclRules(value: unknown): AclRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((entry): entry is Record<string, unknown> => entry != null && typeof entry === "object")
    .map((entry) => {
      const rule: AclRule = {
        action: typeof entry.action === "string" ? entry.action : "accept",
        src: toStringList(entry.src),
        dst: toStringList(entry.dst),
        extra: extraKeys(entry, ACL_RULE_KEYS),
      };
      if (typeof entry.proto === "string" && entry.proto.length > 0) {
        rule.proto = entry.proto;
      }
      return rule;
    });
}

function toSshRules(value: unknown): SshRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((entry): entry is Record<string, unknown> => entry != null && typeof entry === "object")
    .map((entry) => {
      const rule: SshRule = {
        action: typeof entry.action === "string" ? entry.action : "accept",
        src: toStringList(entry.src),
        dst: toStringList(entry.dst),
        users: toStringList(entry.users),
        extra: extraKeys(entry, SSH_RULE_KEYS),
      };
      if (typeof entry.checkPeriod === "string" && entry.checkPeriod.length > 0) {
        rule.checkPeriod = entry.checkPeriod;
      }
      return rule;
    });
}

function toGrants(value: unknown): Grant[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((entry): entry is Record<string, unknown> => entry != null && typeof entry === "object")
    .map((entry) => ({
      src: toStringList(entry.src),
      dst: toStringList(entry.dst),
      ip: toStringList(entry.ip),
      via: toStringList(entry.via),
      extra: extraKeys(entry, GRANT_KEYS),
    }));
}

function toAutoApprovers(value: unknown): AutoApprovers {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return { routes: {}, exitNode: [], extra: {} };
  }

  const record = value as Record<string, unknown>;
  return {
    routes: toStringListMap(record.routes),
    exitNode: toStringList(record.exitNode),
    extra: extraKeys(record, AUTO_APPROVER_KEYS),
  };
}

// Fields with no editor — `srcPosture`, `acceptEnv` — ride along untouched.
function extraKeys(entry: Record<string, unknown>, known: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (!known.includes(key)) {
      out[key] = value;
    }
  }
  return out;
}

function compactAclRule(rule: AclRule): Record<string, unknown> {
  const out: Record<string, unknown> = { action: rule.action, src: rule.src, dst: rule.dst };
  if (rule.proto) out.proto = rule.proto;
  return { ...out, ...rule.extra };
}

function compactSshRule(rule: SshRule): Record<string, unknown> {
  const out: Record<string, unknown> = {
    action: rule.action,
    src: rule.src,
    dst: rule.dst,
    users: rule.users,
  };
  if (rule.checkPeriod) out.checkPeriod = rule.checkPeriod;
  return { ...out, ...rule.extra };
}

function compactGrant(grant: Grant): Record<string, unknown> {
  const out: Record<string, unknown> = { src: grant.src, dst: grant.dst };
  if (grant.ip.length > 0) out.ip = grant.ip;
  if (grant.via.length > 0) out.via = grant.via;
  return { ...out, ...grant.extra };
}

function compactAutoApprovers(approvers: AutoApprovers): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (Object.keys(approvers.routes).length > 0) out.routes = approvers.routes;
  if (approvers.exitNode.length > 0) out.exitNode = approvers.exitNode;
  return { ...out, ...approvers.extra };
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter((value) => value.length > 0)));
}

// Rules wider than this are broken across multiple lines.
const INLINE_WIDTH = 120;

// Keeps arrays of primitives, and short rule objects, on one line, the way
// Tailscale and Headscale policy examples are written.
function format(value: unknown, indent: string, allowInline = false, unit = "  "): string {
  const inner = indent + unit;

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    if (value.every(isPrimitive)) {
      return `[${value.map((entry) => JSON.stringify(entry)).join(", ")}]`;
    }
    // Rules live inside arrays, and those are the objects worth inlining.
    const entries = value.map((entry) => `${inner}${format(entry, inner, true, unit)}`);
    return `[\n${entries.join(",\n")}\n${indent}]`;
  }

  if (value != null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      return "{}";
    }

    const inline = allowInline ? inlineObject(entries) : undefined;
    if (inline !== undefined && indent.length + inline.length <= INLINE_WIDTH) {
      return inline;
    }

    const body = entries.map(
      ([key, entry]) => `${inner}${JSON.stringify(key)}: ${format(entry, inner, false, unit)}`,
    );
    return `{\n${body.join(",\n")}\n${indent}}`;
  }

  return JSON.stringify(value);
}

// Returns undefined when the object has to be expanded.
function inlineObject(entries: [string, unknown][]): string | undefined {
  const parts: string[] = [];
  for (const [key, value] of entries) {
    if (isPrimitive(value)) {
      parts.push(`${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      continue;
    }
    if (Array.isArray(value) && value.every(isPrimitive)) {
      parts.push(
        `${JSON.stringify(key)}: [${value.map((entry) => JSON.stringify(entry)).join(", ")}]`,
      );
      continue;
    }
    return undefined;
  }

  return `{ ${parts.join(", ")} }`;
}

function isPrimitive(value: unknown): boolean {
  return value === null || typeof value !== "object";
}
