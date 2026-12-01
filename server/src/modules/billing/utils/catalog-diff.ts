import { isDeepStrictEqual } from 'node:util';

export type CatalogTargetType = 'Plan' | 'Product';

/** A row as `to_jsonb` gives it, so every build of a pool reads one shape. */
export type CatalogRow = Record<string, unknown>;

export interface CatalogEntry {
  type: CatalogTargetType;
  id: string;
  row: CatalogRow;
}

export interface CatalogChange {
  type: CatalogTargetType;
  id: string;
  operation: 'create' | 'update' | 'delete';
  /** The fields that differ; every field of a created or a deleted row. */
  before: CatalogRow | null;
  after: CatalogRow | null;
}

function byTarget(entries: CatalogEntry[]): Map<string, CatalogEntry> {
  return new Map(entries.map((entry) => [`${entry.type}:${entry.id}`, entry]));
}

/**
 * A field that only one side has is a column that a migration added or
 * dropped, and not a change of the catalog.
 */
function changedFields(before: CatalogRow, after: CatalogRow): string[] {
  return Object.keys(before).filter(
    (field) =>
      Object.hasOwn(after, field) &&
      !isDeepStrictEqual(before[field], after[field])
  );
}

function pick(row: CatalogRow, fields: string[]): CatalogRow {
  return Object.fromEntries(fields.map((field) => [field, row[field]]));
}

export function diffCatalog(
  before: CatalogEntry[],
  after: CatalogEntry[]
): CatalogChange[] {
  const old = byTarget(before);
  const current = byTarget(after);
  const changes: CatalogChange[] = [];

  for (const [target, { type, id, row }] of current) {
    const previous = old.get(target);

    if (!previous) {
      changes.push({ type, id, operation: 'create', before: null, after: row });
      continue;
    }

    const fields = changedFields(previous.row, row);

    if (fields.length > 0) {
      changes.push({
        type,
        id,
        operation: 'update',
        before: pick(previous.row, fields),
        after: pick(row, fields)
      });
    }
  }

  for (const [target, { type, id, row }] of old) {
    if (!current.has(target)) {
      changes.push({ type, id, operation: 'delete', before: row, after: null });
    }
  }

  return changes;
}
