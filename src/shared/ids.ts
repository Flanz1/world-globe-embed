/**
 * The one id pattern: what a map (region), pin, route, slot, base map or folder id may be. Lowercase letters, digits
 * and dashes, 1 to 64 long, starting with a letter or digit. The schemas (schema/*.schema.json) spell the same pattern
 * as a string (tests/ids.test.ts checks they agree). No DOM: the build, the pages and the admin API all use it.
 */
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
