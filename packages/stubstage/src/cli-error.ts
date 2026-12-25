/** A refusal of the command line: the exit code and the parts of the error line. */
export class CliError extends Error {
  readonly exit: 1 | 2 | 3;
  readonly code: string;
  readonly problems: object[] | undefined;
  constructor(exit: 1 | 2 | 3, code: string, message: string, problems?: object[]) {
    super(message);
    this.exit = exit;
    this.code = code;
    this.problems = problems;
  }
}

export const usage = (message: string) => new CliError(2, 'USAGE', message);
