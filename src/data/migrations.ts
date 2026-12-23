import { createDefaultDb, DEFAULT_FLAGS, DEFAULT_SETTINGS } from './defaults';
import { DbSchema, SCHEMA_VERSION, type AnexoDb } from './schema';

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RawRecord)
    : {};
}

function normalizeSettings(raw: unknown): RawRecord {
  const value = asRecord(raw);
  const features = asRecord(value.features);
  const ui = asRecord(value.ui);
  const ai = asRecord(value.ai);
  return {
    ...DEFAULT_SETTINGS,
    ...value,
    features: { ...DEFAULT_SETTINGS.features, ...features },
    ui: { ...DEFAULT_SETTINGS.ui, ...ui },
    ai: { ...DEFAULT_SETTINGS.ai, ...ai },
  };
}

function normalizeFlags(raw: unknown): RawRecord {
  return { ...DEFAULT_FLAGS, ...asRecord(raw) };
}

/**
 * Pure migration map. Each entry upgrades from its key version to the next.
 * Version 0 covers an absent/unknown document: merge over defaults and adopt v1.
 */
const migrations: Record<number, (input: RawRecord) => RawRecord> = {
  0: (input) => {
    const base = createDefaultDb() as unknown as RawRecord;
    return {
      ...base,
      ...input,
      schemaVersion: 1,
      settings: normalizeSettings(input.settings),
      flags: normalizeFlags(input.flags),
    };
  },
};

export class DbTooNewError extends Error {
  constructor(version: number) {
    super(`Anexo data was created by a newer version (schema ${version})`);
    this.name = 'DbTooNewError';
  }
}

/** Validate and migrate an unknown stored payload. Returns null when nothing is stored. */
export function normalizeDb(raw: unknown): AnexoDb | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Stored Anexo data is not an object');
  }

  let document = asRecord(raw);
  if (
    document.schemaVersion !== undefined &&
    (typeof document.schemaVersion !== 'number' ||
      !Number.isInteger(document.schemaVersion) ||
      document.schemaVersion < 0)
  ) {
    throw new Error(`Invalid Anexo schema version: ${String(document.schemaVersion)}`);
  }
  let version = typeof document.schemaVersion === 'number' ? document.schemaVersion : 0;

  if (version > SCHEMA_VERSION) throw new DbTooNewError(version);

  while (version < SCHEMA_VERSION) {
    const migrate = migrations[version];
    if (!migrate) throw new Error(`Missing migration from schema ${version}`);
    document = migrate(document);
    version += 1;
  }

  // Fill any fields missing from an older-but-known document before strict validation.
  const base = createDefaultDb() as unknown as RawRecord;
  document = {
    ...base,
    ...document,
    schemaVersion: SCHEMA_VERSION,
    settings: normalizeSettings(document.settings),
    flags: normalizeFlags(document.flags),
  };

  return repairIntegrity(DbSchema.parse(document));
}

function rekeyRecord<T extends { id: string }>(record: Record<string, T>): Record<string, T> {
  const clean: Record<string, T> = {};
  for (const value of Object.values(record)) {
    clean[value.id] = value;
  }
  return clean;
}

/**
 * Enforce key/id parity, drop dangling references, and break parent cycles so
 * imported or migrated snapshots satisfy the same invariants as live commands.
 */
export function repairIntegrity(db: AnexoDb): AnexoDb {
  const folders = rekeyRecord(db.folders);
  for (const folder of Object.values(folders)) {
    if (
      folder.parentId !== null &&
      (!Object.hasOwn(folders, folder.parentId) || folder.parentId === folder.id)
    ) {
      folder.parentId = null;
    }
  }

  // Break any parent cycles by clearing the first back-edge encountered.
  for (const folder of Object.values(folders)) {
    const visited = new Set<string>([folder.id]);
    let current = folder.parentId;
    while (current !== null) {
      if (visited.has(current)) {
        folder.parentId = null;
        break;
      }
      visited.add(current);
      current = Object.hasOwn(folders, current) ? folders[current]!.parentId : null;
    }
  }

  const conversationFolders: Record<string, string> = {};
  for (const [conversationId, folderId] of Object.entries(db.conversationFolders)) {
    if (Object.hasOwn(folders, folderId)) {
      conversationFolders[conversationId] = folderId;
    }
  }

  return {
    ...db,
    folders,
    conversationFolders,
    bookmarks: rekeyRecord(db.bookmarks),
    notes: rekeyRecord(db.notes),
    prompts: rekeyRecord(db.prompts),
    installedPacks: rekeyRecord(db.installedPacks),
    settings: {
      ...db.settings,
      ui: {
        ...db.settings.ui,
        collapsedFolderIds: db.settings.ui.collapsedFolderIds.filter((id) =>
          Object.hasOwn(folders, id),
        ),
      },
    },
  };
}
