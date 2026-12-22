export const ALL: string[];
export const QUARANTINED: Record<string, string>;
export const GROUPS: Record<string, string[]>;
export const SUITE_ROOTS: Record<string, string[]>;
export function readSuites(dir?: string): { name: string; roots: string[]; editor: boolean; weight: number; quarantine: string }[];
export interface Context {
  before?: (file: string) => string | null;
  after?: (file: string) => string | null;
}
export function select(files: string[], ctx?: Context): string[];
export function explain(files: string[], ctx?: Context): Map<string, string[]>;
export function explainMarkdown(files: string[], why: Map<string, string[]>): string;
export function runtimePackages(lock: { packages?: Record<string, Record<string, unknown>> }): Set<string>;
export function changes(base: string, cwd?: string): { files: string[]; ctx: Context };
export const SETUP: number;
export function underweight(results: { name: string; secs: number }[], suites?: { name: string; weight: number }[]): { name: string; weight: number; fits: number }[];
export function shard(names: string[], maxShards?: number, target?: number): string[][];
