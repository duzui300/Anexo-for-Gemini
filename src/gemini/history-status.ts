/**
 * Last scraped history count, shared with the About diagnostics. Kept in a
 * dependency-free module so selectors never import the conversation adapter.
 */
let parsedHistoryRows = 0;

export function setParsedHistoryRows(count: number): void {
  parsedHistoryRows = count;
}

export function getParsedHistoryRows(): number {
  return parsedHistoryRows;
}
