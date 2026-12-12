/** Types for md.js (the overview page's reading of the diagram files), for tests/overview.test.ts. */
export type Block = { section?: string } & (
  | { kind: "h"; level: number; md: string }
  | { kind: "p" | "quote"; md: string }
  | { kind: "list"; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "diagram" }
  | { kind: "code"; text: string }
);
export interface Doc {
  file: string;
  id: string;
  title: string;
  intro: string;
  mermaid: string | null;
  blocks: Block[];
}
export interface IndexEntry {
  id: string;
  file: string;
  n: number;
  title: string;
  answers: string;
}
export interface Detail {
  score: number;
  block: Block;
  row?: string[];
}
export interface Ctx {
  file?: string;
}

export const REPO_URL: string;
export const NODE_DIAGRAMS: Record<string, Record<string, string[]>>;
export function esc(s: unknown): string;
export function resolveLink(url: string, file: string): { diagram: string; hash: string } | { href: string | null };
export function inline(md: string, ctx?: Ctx): string;
export function plain(md: string): string;
export function parseDoc(text: string, file: string): Doc;
export function parseIndex(readme: string): IndexEntry[];
export function labelLines(label: string): string[];
export function labelFiles(label: string): string[];
export function nodeDetails(doc: Doc, node: { id: string; label: string }, max?: number): Detail[];
export function nodeDiagrams(doc: Doc, node: { id: string; label: string }, details?: Detail[]): string[];
export function blocksHtml(blocks: Block[], ctx: { file: string }): string;
export function slug(md: string): string;
