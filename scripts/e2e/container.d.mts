export function missingLibraries(ldd: string): string[];
export function containerArgs(o: { root: string; image: string; args: string[]; env: Record<string, string | undefined>; mounts?: string[]; files?: [string, string][]; user?: string }): string[];
export function namedFiles(root: string, env: Record<string, string | undefined>): [string, string][];
export function inContainer(root: string, args: string[]): Promise<number | null>;
