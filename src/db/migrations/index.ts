// Static imports so migrations are embedded in `bun build --compile` (spec §4.1).
import m001 from "./001_initial.sql" with { type: "text" };

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [{ version: 1, name: "initial", sql: m001 }];
