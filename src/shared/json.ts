/**
 * Region files as text: pretty-printed JSON, except that a position stays on one line. [lon, lat] on a
 * line of its own costs about 33 bytes instead of 68 as three-line arrays, and diffs still read one
 * vertex per line. Same data either way; only whitespace differs.
 */
const NUMBER = String.raw`-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`;
// A string literal (left as it is) or a pair of numbers. Matching strings first means "[1,2]" inside one is never touched.
const STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const PAIR = new RegExp(String.raw`${STRING}|\[\s*(${NUMBER}),\s*(${NUMBER})\s*\]`, "g");

export function stringifyCompact(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(PAIR, (m: string, a?: string, b?: string) => (a === undefined ? m : `[${a}, ${b}]`));
}

/** A file's text as the admin page saves it: `stringifyCompact` plus a final newline. */
export const serialize = (value: unknown): string => stringifyCompact(value) + "\n";
