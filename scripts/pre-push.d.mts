/** Types for `pre-push.mjs`, so a test can import it. */
export const CHECKS: string[];
export function needsChecks(stdin: string): boolean;
export function runChecks(
  stdin: string,
  options?: {
    spawn?: (command: string, options: object) => { status: number | null };
    out?: { log: (message: string) => void; error: (message: string) => void };
  },
): number;
