/** Types for check-copies.mjs (the hand-kept copies check). */
export interface Region {
  code: string;
  compared: string | null;
  line: number;
}
export interface Copy {
  path: string;
  name?: string;
  other: string;
  otherName?: string;
  repo: string;
}
/** With `hash`, the comments are `#` lines (a workflow). */
export function codeOnly(all: string[], hash?: boolean): string;
/** `file` is the copy's path: a `.yml` file has `#` comments, and its `name` is a step's. */
export function region(text: string, name?: string, file?: string): Region | null;
export function verdict(
  copy: Copy,
  here: Region | null,
  thereNow: Region | null,
  thereThen: Region | null,
): { level: "ok" | "notice" | "warning"; text: string };
export function annotation(level: "notice" | "warning", file: string | null, line: number, text: string): string;
