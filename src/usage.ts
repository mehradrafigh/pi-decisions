export type Usage = {
  input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
};

/** tool_result usage is replaced, not automatically added; preserve the original tool's accounting. */
export function withLocalUsage(inputTokens: number, previous?: Usage): Usage {
  return {
    input: (previous?.input ?? 0) + inputTokens,
    output: previous?.output ?? 0,
    cacheRead: previous?.cacheRead ?? 0,
    cacheWrite: previous?.cacheWrite ?? 0,
    totalTokens: (previous?.totalTokens ?? 0) + inputTokens,
    cost: previous ? { ...previous.cost } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}
