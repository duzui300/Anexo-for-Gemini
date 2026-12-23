import { describe, expect, it } from 'vitest';
import type { Folder } from '../../src/data/schema';
import {
  buildFolderTree,
  computeFolderMove,
  countAssignedConversations,
  flattenFolderTree,
  folderDescendantIds,
  nextFolderOrder,
  siblingOrder,
} from '../../src/domain/folder-tree';

function makeFolder(id: string, patch: Partial<Folder> = {}): Folder {
  return {
    id,
    name: id,
    color: '#14b8a6',
    parentId: null,
    order: 100,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

describe('buildFolderTree', () => {
  it('sorts siblings by order and nests children', () => {
    const tree = buildFolderTree({
      b: makeFolder('b', { order: 200 }),
      a: makeFolder('a', { order: 100 }),
      child: makeFolder('child', { parentId: 'a', order: 50 }),
      grandchild: makeFolder('grandchild', { parentId: 'child', order: 10 }),
    });

    expect(tree.map((node) => node.folder.id)).toEqual(['a', 'b']);
    expect(tree[0]?.children[0]?.folder.id).toBe('child');
    expect(tree[0]?.children[0]?.children[0]?.folder.id).toBe('grandchild');
  });

  it('keeps orphans and cycles visible at the root', () => {
    const tree = buildFolderTree({
      orphan: makeFolder('orphan', { parentId: 'missing' }),
      a: makeFolder('a', { parentId: 'b' }),
      b: makeFolder('b', { parentId: 'a' }),
    });
    expect(tree).toHaveLength(3);
  });
});

describe('flattenFolderTree', () => {
  it('hides children of collapsed folders', () => {
    const tree = buildFolderTree({
      a: makeFolder('a'),
      child: makeFolder('child', { parentId: 'a' }),
      b: makeFolder('b', { order: 200 }),
    });

    expect(flattenFolderTree(tree, new Set()).map((row) => row.folder.id)).toEqual([
      'a',
      'child',
      'b',
    ]);
    expect(flattenFolderTree(tree, new Set(['a'])).map((row) => row.folder.id)).toEqual(['a', 'b']);
  });
});

describe('folder helpers', () => {
  it('collects descendants without recursing forever on cycles', () => {
    const folders = {
      a: makeFolder('a'),
      b: makeFolder('b', { parentId: 'a' }),
      c: makeFolder('c', { parentId: 'b' }),
      loop: makeFolder('loop', { parentId: 'c' }),
    };
    folders.a.parentId = 'loop';

    expect([...folderDescendantIds(folders, 'a')].sort()).toEqual(['a', 'b', 'c', 'loop']);
  });

  it('returns a sibling order above the current maximum', () => {
    const folders = {
      a: makeFolder('a', { order: 300 }),
      b: makeFolder('b', { order: 100 }),
      child: makeFolder('child', { parentId: 'a', order: 900 }),
    };
    expect(nextFolderOrder(folders, null)).toBe(400);
    expect(nextFolderOrder(folders, 'a')).toBe(1000);
  });

  it('computes midpoint orders for sibling drops', () => {
    const folders = {
      a: makeFolder('a', { order: 100 }),
      b: makeFolder('b', { order: 200 }),
      c: makeFolder('c', { order: 300 }),
      child: makeFolder('child', { parentId: 'a', order: 100 }),
    };

    expect(siblingOrder(folders, 'b', 'before')).toBe(150);
    expect(siblingOrder(folders, 'b', 'after')).toBe(250);
    expect(siblingOrder(folders, 'a', 'before')).toBe(0);
    expect(siblingOrder(folders, 'c', 'after')).toBe(400);
    expect(siblingOrder(folders, 'child', 'after')).toBe(200);
    expect(siblingOrder(folders, 'missing', 'after')).toBeNull();
  });
});

describe('countAssignedConversations', () => {
  it('counts every assignment for the folder and all of its ancestors', () => {
    const folders = {
      a: makeFolder('a'),
      b: makeFolder('b', { parentId: 'a' }),
      c: makeFolder('c', { parentId: 'b' }),
      other: makeFolder('other', { order: 200 }),
    };

    expect(
      countAssignedConversations(folders, { 'conv-1': 'c', 'conv-2': 'b', 'conv-3': 'a' }),
    ).toEqual({ c: 1, b: 2, a: 3 });
  });

  it('ignores assignments to missing folders and stops on cycles', () => {
    const folders = {
      a: makeFolder('a', { parentId: 'c' }),
      b: makeFolder('b', { parentId: 'a' }),
      c: makeFolder('c', { parentId: 'b' }),
    };

    expect(countAssignedConversations(folders, { 'conv-1': 'missing' })).toEqual({});
    expect(countAssignedConversations(folders, { 'conv-2': 'a' })).toEqual({ a: 1, c: 1, b: 1 });
  });
});

describe('computeFolderMove', () => {
  it('reorders siblings up and down and disables boundary moves', () => {
    const folders = {
      a: makeFolder('a', { order: 100 }),
      b: makeFolder('b', { order: 200 }),
      c: makeFolder('c', { order: 300 }),
    };

    expect(computeFolderMove(folders, 'a', 'moveUp')).toBeNull();
    expect(computeFolderMove(folders, 'b', 'moveUp')).toEqual({ parentId: null, order: 0 });
    expect(computeFolderMove(folders, 'c', 'moveUp')).toEqual({ parentId: null, order: 150 });

    expect(computeFolderMove(folders, 'c', 'moveDown')).toBeNull();
    expect(computeFolderMove(folders, 'a', 'moveDown')).toEqual({ parentId: null, order: 250 });
    expect(computeFolderMove(folders, 'b', 'moveDown')).toEqual({ parentId: null, order: 400 });
  });

  it('nests inside the previous sibling and disables when first sibling', () => {
    const folders = {
      a: makeFolder('a', { order: 100 }),
      aChild: makeFolder('aChild', { parentId: 'a', order: 50 }),
      b: makeFolder('b', { order: 200 }),
    };

    expect(computeFolderMove(folders, 'a', 'nestInPrevious')).toBeNull();
    expect(computeFolderMove(folders, 'b', 'nestInPrevious')).toEqual({
      parentId: 'a',
      order: 150,
      expandParentId: 'a',
    });
  });

  it('promotes subfolders to parent level or root and disables on root folders', () => {
    const folders = {
      rootA: makeFolder('rootA', { order: 100 }),
      rootB: makeFolder('rootB', { order: 200 }),
      child: makeFolder('child', { parentId: 'rootA', order: 100 }),
      grandchild: makeFolder('grandchild', { parentId: 'child', order: 100 }),
    };

    expect(computeFolderMove(folders, 'rootA', 'moveToParent')).toBeNull();
    expect(computeFolderMove(folders, 'rootA', 'moveToRoot')).toBeNull();

    expect(computeFolderMove(folders, 'child', 'moveToParent')).toEqual({
      parentId: null,
      order: 150,
    });
    expect(computeFolderMove(folders, 'grandchild', 'moveToParent')).toEqual({
      parentId: 'rootA',
      order: 200,
    });
    expect(computeFolderMove(folders, 'grandchild', 'moveToRoot')).toEqual({
      parentId: null,
      order: 300,
    });
  });

  it('returns null for missing folders and prevents cycle moves', () => {
    const cyclic = {
      a: makeFolder('a', { parentId: 'b', order: 100 }),
      b: makeFolder('b', { parentId: 'a', order: 200 }),
    };
    expect(computeFolderMove(cyclic, 'missing', 'moveUp')).toBeNull();
    expect(computeFolderMove(cyclic, 'b', 'moveToParent')).toBeNull();
  });
});
