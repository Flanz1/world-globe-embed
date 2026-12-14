/** CLI: detect, check, apply or undo a map's alignment after a re-upload. `npm run align -- --help` lists the commands. */
import { run } from "./lib/align-cli.ts";

process.exitCode = await run(process.argv.slice(2));
