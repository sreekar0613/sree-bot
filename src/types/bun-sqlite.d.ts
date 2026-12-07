// Minimal type declarations for the parts of Bun's built-in `bun:sqlite` this
// project uses. Written by hand to avoid adding @types/bun as a dependency.
// Reference: https://bun.sh/docs/api/sqlite
declare module "bun:sqlite" {
  export type SQLQueryBindings = string | number | bigint | boolean | null | Uint8Array;

  export interface Changes {
    changes: number;
    lastInsertRowid: number | bigint;
  }

  export class Statement<Row = unknown, Params extends SQLQueryBindings[] = SQLQueryBindings[]> {
    all(...params: Params): Row[];
    get(...params: Params): Row | null;
    run(...params: Params): Changes;
    finalize(): void;
  }

  export interface DatabaseOptions {
    readonly?: boolean;
    create?: boolean;
    readwrite?: boolean;
    strict?: boolean;
  }

  export class Database {
    constructor(filename?: string, options?: DatabaseOptions);
    run(sql: string, ...params: SQLQueryBindings[]): Changes;
    query<Row = unknown, Params extends SQLQueryBindings[] = SQLQueryBindings[]>(
      sql: string,
    ): Statement<Row, Params>;
    transaction<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R;
    close(throwOnError?: boolean): void;
  }
}
