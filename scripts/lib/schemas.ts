/**
 * The JSON schemas by name: schema/<file>. The one list that `npm run validate` (scripts/lib/content.ts) and the
 * Worker's generated validators (scripts/build-worker-validators.ts, `validate<Name>`) are compiled from.
 */
export const SCHEMAS = {
  region: "region.schema.json",
  access: "access.schema.json",
  categories: "categories.schema.json",
  slots: "slots.schema.json",
  map: "map.schema.json",
  pin: "pin.schema.json",
  route: "route.schema.json",
  prefs: "prefs.schema.json",
  align: "align.schema.json",
} as const;

export type SchemaName = keyof typeof SCHEMAS;

/** The name of a schema's generated validator: region → validateRegion. */
export const validatorName = (name: SchemaName): string => `validate${name[0].toUpperCase()}${name.slice(1)}`;
