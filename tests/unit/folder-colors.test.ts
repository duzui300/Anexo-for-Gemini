import { describe, expect, it } from 'vitest';
import { FOLDER_COLORS, folderColor, nextFolderColor } from '@/domain/folder-colors';

describe('folder colors', () => {
  it('offers twelve distinct swatches', () => {
    expect(FOLDER_COLORS).toHaveLength(12);
    expect(new Set(FOLDER_COLORS).size).toBe(12);
  });

  it('maps the earlier warm palette onto the nearest named swatch', () => {
    expect(folderColor('#6b4f3a')).toBe('#795548');
    expect(folderColor('#667a55')).toBe('#188038');
    expect(folderColor('#4f7c85')).toBe('#007b83');
    expect(folderColor('#6a6f9e')).toBe('#3f51b5');
    expect(folderColor('#a45f72')).toBe('#d01884');
  });

  it('maps the legacy saturated palette onto the nearest named swatch', () => {
    expect(folderColor('#14b8a6')).toBe('#007b83');
    expect(folderColor('#0ea5e9')).toBe('#1a73e8');
    expect(folderColor('#6366f1')).toBe('#3f51b5');
    expect(folderColor('#8b5cf6')).toBe('#9334e6');
    expect(folderColor('#ec4899')).toBe('#d01884');
  });

  it('keeps unknown colors and falls back for empty values', () => {
    expect(folderColor('#123456')).toBe('#123456');
    expect(folderColor(null)).toBe(FOLDER_COLORS[0]);
    expect(folderColor(undefined)).toBe(FOLDER_COLORS[0]);
  });

  it('cycles through the palette and wraps', () => {
    expect(nextFolderColor(FOLDER_COLORS[0])).toBe(FOLDER_COLORS[1]);
    expect(nextFolderColor(FOLDER_COLORS[FOLDER_COLORS.length - 1]!)).toBe(FOLDER_COLORS[0]);
    expect(nextFolderColor('#14b8a6')).toBe(FOLDER_COLORS[FOLDER_COLORS.indexOf('#007b83') + 1]);
  });
});
