/** Types for deploy-scope.mjs (whether a deploy may leave out the typecheck, lint and unit tests). */
export function commitIn(text: string): string | null;
export function isContent(file: string): boolean;
export function scope(live: string | null, cwd?: string): { contentOnly: boolean; why: string };
export function liveCommit(site: string, get?: (url: string, init?: RequestInit) => Promise<Response>): Promise<string | null>;
