export const FOLDER_COLORS = [
  '#1a73e8',
  '#d93025',
  '#f9ab00',
  '#188038',
  '#9334e6',
  '#007b83',
  '#e8710a',
  '#d01884',
  '#3f51b5',
  '#7cb342',
  '#00acc1',
  '#795548',
] as const;

/**
 * Older folders may still carry the earlier warm palette or the original
 * saturated one. Map both onto the nearest Google Material hue.
 */
const LEGACY_COLORS: Record<string, string> = {
  // Earlier warm palette.
  '#6b4f3a': '#795548', // bark -> brown
  '#8b9d77': '#7cb342', // sage -> lime
  '#b08968': '#e8710a', // clay -> orange
  '#a65b45': '#d93025', // terracotta -> red
  '#667a55': '#188038', // moss -> green
  '#c9a26b': '#f9ab00', // sand -> yellow
  '#7a6a58': '#795548', // stone -> brown
  '#9e8c6a': '#f9ab00', // wheat -> yellow
  '#4f7c85': '#007b83', // river -> teal
  '#6a6f9e': '#3f51b5', // iris -> indigo
  '#8a5f7d': '#9334e6', // plum -> purple
  '#a45f72': '#d01884', // rose -> pink
  // Original saturated palette.
  '#14b8a6': '#007b83',
  '#0ea5e9': '#1a73e8',
  '#6366f1': '#3f51b5',
  '#8b5cf6': '#9334e6',
  '#ec4899': '#d01884',
  '#f59e0b': '#f9ab00',
  '#ef4444': '#d93025',
  '#84cc16': '#7cb342',
};

/** Maps older palettes onto the Material palette without rewriting stored data. */
export function folderColor(color: string | null | undefined): string {
  if (!color) return FOLDER_COLORS[0];
  return LEGACY_COLORS[color] ?? color;
}

export function nextFolderColor(current: string): string {
  const index = FOLDER_COLORS.indexOf(folderColor(current) as (typeof FOLDER_COLORS)[number]);
  return FOLDER_COLORS[(index + 1) % FOLDER_COLORS.length]!;
}
