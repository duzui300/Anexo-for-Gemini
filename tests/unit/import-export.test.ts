import { describe, expect, it } from 'vitest';
import { createDefaultDb } from '@/data/defaults';
import { parseDbFile, serializeDb } from '@/data/import-export';

describe('parseDbFile', () => {
  it('round-trips a serialized Anexo backup', () => {
    const db = createDefaultDb();
    expect(parseDbFile(serializeDb(db))).toEqual(db);
  });

  it('accepts a raw database document from an older backup', () => {
    const db = createDefaultDb();
    expect(parseDbFile(JSON.stringify(db))).toEqual(db);
  });

  it('rejects objects that do not identify themselves as Anexo data', () => {
    expect(() => parseDbFile('{}')).toThrow(/not an Anexo backup/);
    expect(() => parseDbFile('{"foo":1}')).toThrow(/not an Anexo backup/);
    expect(() => parseDbFile('{"app":"anexo","db":{}}')).toThrow(/not an Anexo backup/);
  });

  it('rejects arrays and primitives', () => {
    expect(() => parseDbFile('[]')).toThrow(/not an Anexo backup/);
    expect(() => parseDbFile('"anexo"')).toThrow(/not an Anexo backup/);
  });

  it('rejects invalid JSON with a specific message', () => {
    expect(() => parseDbFile('{')).toThrow(/not valid JSON/);
  });
});
