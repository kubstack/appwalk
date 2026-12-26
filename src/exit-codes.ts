/** Process exit codes shared by the report contract and top-level CLI failures. */
export const EXIT_CODES = {
  success: 0,
  findings: 1,
  executionError: 2,
  inconclusive: 3,
  /** 128 + the signal number, the shell convention for a process ended by a signal. */
  interrupted: 130,
  terminated: 143,
} as const;
