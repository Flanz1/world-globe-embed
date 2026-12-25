export function missingLibraries(ldd: string): string[];
export function containerArgs(o: { engine: string; root: string; image: string; args: string[]; env: Record<string, string | undefined>; mounts?: string[]; uid?: number; gid?: number }): string[];
export function inContainer(root: string, args: string[]): Promise<number | null>;
