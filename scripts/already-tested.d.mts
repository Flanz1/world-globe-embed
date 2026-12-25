/** Types for already-tested.mjs (what a pull request already proved about the commit a deploy publishes). */
interface Job {
  name: string;
  steps?: { name: string; conclusion: string | null }[];
}
export function passedSuites(jobs: Job[]): string[];
export function alreadyTested(tree: string, get: (path: string) => Promise<unknown>): Promise<{ suites: string[]; checked: boolean }>;
