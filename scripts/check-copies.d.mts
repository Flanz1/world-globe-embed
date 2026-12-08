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
export function codeOnly(all: string[]): string;
export function region(text: string, name?: string): Region | null;
export function verdict(
  copy: Copy,
  here: Region | null,
  thereNow: Region | null,
  thereThen: Region | null,
): { level: "ok" | "notice" | "warning"; text: string };
export function annotation(level: "notice" | "warning", file: string | null, line: number, text: string): string;
