/**
 * Schema errors in words: how `npm run validate` (scripts/lib/content.ts) and the admin API (worker/src/http.ts) say
 * what a JSON schema found wrong with a file. The errors are typed by their shape, so nothing here imports Ajv: the
 * Worker bundles this file. No DOM.
 */

/** One schema error, as much of Ajv's ErrorObject as the wording reads. */
export interface SchemaErrorLike {
  keyword: string;
  /** JSON Pointer to the value, "" for the whole file. */
  instancePath: string;
  message?: string;
  params?: Record<string, unknown>;
}

/** Where in the file ("properties.color", or "(top level)") and what is wrong there. */
export interface SchemaProblem {
  at: string;
  msg: string;
}

/** Each error in words, leaving out the ones that only repeat another (an if/then/else failure always comes with the error inside the branch). */
export function schemaProblems(errors: readonly SchemaErrorLike[] | null | undefined): SchemaProblem[] {
  return (errors ?? [])
    .filter((e) => e.keyword !== "if")
    .map((e) => {
      const at = e.instancePath ? e.instancePath.replace(/^\//, "").replace(/\//g, ".") : "(top level)";
      let msg = e.message ?? "is invalid";
      if (e.keyword === "additionalProperties") msg = `has an unknown field "${(e.params as { additionalProperty: string }).additionalProperty}"`;
      if (e.keyword === "propertyNames") msg = `slot names must be lowercase letters, digits and dashes`;
      if (e.keyword === "enum") msg += `: ${JSON.stringify((e.params as { allowedValues: unknown }).allowedValues)}`;
      if (e.keyword === "minItems" && /^geometry\.coordinates(\.\d+){1,2}$/.test(at))
        msg = `has fewer than ${(e.params as { limit: number }).limit} positions; a ring needs at least 4 (3 corners plus the first one repeated at the end)`;
      if (e.keyword === "pattern" && at.endsWith(".color")) msg = "must be a colour like #c0392b or #c33";
      return { at, msg };
    });
}

/** One line per error, `<file>: <where> <what>`, as `npm run validate` lists them. */
export function describeSchemaErrors(file: string, errors: readonly SchemaErrorLike[] | null | undefined): string[] {
  return schemaProblems(errors).map((p) => `${file}: ${p.at} ${p.msg}`);
}
