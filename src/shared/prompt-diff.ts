export interface DiffLine {
  type: 'unchanged' | 'added' | 'removed';
  text: string;
  oldLine?: number;
  newLine?: number;
}

/**
 * Computes a deterministic LCS line-by-line diff between two prompt versions
 * for Super/Platform Admin review and rollback verification.
 */
export function computePromptLineDiff(beforeText: string, afterText: string): {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
} {
  const a = (beforeText || '').split(/\r?\n/);
  const b = (afterText || '').split(/\r?\n/);
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ type: 'unchanged', text: a[i], oldLine: i + 1, newLine: j + 1 });
      unchangedCount++;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'removed', text: a[i], oldLine: i + 1 });
      removedCount++;
      i++;
    } else {
      lines.push({ type: 'added', text: b[j], newLine: j + 1 });
      addedCount++;
      j++;
    }
  }

  while (i < m) {
    lines.push({ type: 'removed', text: a[i], oldLine: i + 1 });
    removedCount++;
    i++;
  }
  while (j < n) {
    lines.push({ type: 'added', text: b[j], newLine: j + 1 });
    addedCount++;
    j++;
  }

  return { lines, addedCount, removedCount, unchangedCount };
}
