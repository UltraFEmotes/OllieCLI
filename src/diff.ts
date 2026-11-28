/**
 * A compact line diff for approval previews: "+ " added, "- " removed, "  " context.
 * Unchanged runs longer than the context are collapsed to "  …".
 */
export function lineDiff(before: string, after: string, context = 3): string {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const middleA = a.slice(start, endA);
  const middleB = b.slice(start, endB);
  let body: string[];
  // Longest-common-subsequence on the changed middle only; very large rewrites show as remove + add.
  if (middleA.length * middleB.length <= 4_000_000) {
    const table = Array.from({ length: middleA.length + 1 }, () => new Uint32Array(middleB.length + 1));
    for (let i = middleA.length - 1; i >= 0; i--) for (let j = middleB.length - 1; j >= 0; j--) {
      table[i]![j] = middleA[i] === middleB[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
    body = [];
    let i = 0, j = 0;
    while (i < middleA.length || j < middleB.length) {
      if (i < middleA.length && j < middleB.length && middleA[i] === middleB[j]) { body.push(`  ${middleA[i]}`); i++; j++; }
      // On ties, removed lines come before the lines that replace them.
      else if (i < middleA.length && (j >= middleB.length || table[i + 1]![j]! >= table[i]![j + 1]!)) { body.push(`- ${middleA[i]}`); i++; }
      else { body.push(`+ ${middleB[j]}`); j++; }
    }
  } else body = [...middleA.map(line => `- ${line}`), ...middleB.map(line => `+ ${line}`)];
  const lines = [...a.slice(Math.max(0, start - context), start).map(line => `  ${line}`), ...body, ...a.slice(endA, endA + context).map(line => `  ${line}`)];
  if (start - context > 0) lines.unshift('  …');
  if (endA + context < a.length) lines.push('  …');
  // Collapse long unchanged stretches inside the change as well.
  const collapsed: string[] = [];
  let run: string[] = [];
  const flush = () => { if (run.length > context * 2 + 1) collapsed.push(...run.slice(0, context), '  …', ...run.slice(-context)); else collapsed.push(...run); run = []; };
  for (const line of lines) { if (line.startsWith('  ') && line !== '  …') run.push(line); else { flush(); collapsed.push(line); } }
  flush();
  return collapsed.join('\n');
}
