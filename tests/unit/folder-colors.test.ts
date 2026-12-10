import { describe, expect, it } from 'vitest';
import { FOLDER_COLORS, folderColor, nextFolderColor } from '@/domain/folder-colors';

describe('folder colors', () => {
  it('offers twelve distinct swatches', () => {
    expect(FOLDER_COLORS).toHaveLength(12);
    expect(new Set(FOLDER_COLORS).size).toBe(12);
  });

  it('maps the legacy palette onto the nearest named swatch', () => {
    expect(folderColor('#14b8a6')).toBe('#4f7c85');
    expect(folderColor('#0ea5e9')).toBe('#6a6f9e');
    expect(folderColor('#6366f1')).toBe('#6a6f9e');
    expect(folderColor('#8b5cf6')).toBe('#8a5f7d');
    expect(folderColor('#ec4899')).toBe('#a45f72');
  });

  it('keeps unknown colors and falls back for empty values', () => {
    expect(folderColor('#123456')).toBe('#123456');
    expect(folderColor(null)).toBe(FOLDER_COLORS[0]);
    expect(folderColor(undefined)).toBe(FOLDER_COLORS[0]);
  });

  it('cycles through the warm palette and wraps', () => {
    expect(nextFolderColor(FOLDER_COLORS[0])).toBe(FOLDER_COLORS[1]);
    expect(nextFolderColor(FOLDER_COLORS[FOLDER_COLORS.length - 1]!)).toBe(FOLDER_COLORS[0]);
    expect(nextFolderColor('#14b8a6')).toBe(FOLDER_COLORS[FOLDER_COLORS.indexOf('#4f7c85') + 1]);
  });
});
