import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import BackgroundRecoveryIndexes from "./Migrations/099_BackgroundRecoveryIndexes.ts";
import WorkflowMailSender from "./Migrations/117_WorkflowMailSender.ts";

// Fork builds recorded TranscriptSearchIndexes as 99, then as 117, before upstream claimed each id.
// The index now runs idempotently as 122, so each such row gets upstream's migration and name.
export const reconcileForkMigrationIds = Effect.fn("reconcileForkMigrationIds")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  const claimed = [
    [99, "BackgroundRecoveryIndexes", BackgroundRecoveryIndexes],
    [117, "WorkflowMailSender", WorkflowMailSender],
  ] as const;
  for (const [id, name, migration] of claimed) {
    const rows = yield* sql<{ readonly name: string }>`
      SELECT name FROM effect_sql_migrations WHERE migration_id = ${id}
    `;
    if (rows[0]?.name !== "TranscriptSearchIndexes") continue;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* migration;
        yield* sql`UPDATE effect_sql_migrations SET name = ${name} WHERE migration_id = ${id}`;
      }),
    );
  }
});
