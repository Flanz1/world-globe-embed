/** Types for import-graph.mjs. */
export interface Edge {
  from: string;
  to: string;
  typeOnly: boolean;
}
export function sourceFiles(root: string, dir: string, out?: string[]): string[];
export function workersOf(file: string, text: string): string[];
export function importsOf(file: string, text: string): Edge[];
export function importEdges(root: string, dirs: string[]): Edge[];
export function reach(roots: string[], next: (file: string) => Iterable<string>, cut?: ReadonlySet<string>): Set<string>;
export function adjacency(edges: readonly { from: string; to: string }[], reverse?: boolean): Map<string, string[]>;
export function cycles(edges: readonly { from: string; to: string }[]): string[];
