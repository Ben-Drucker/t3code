import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import BackgroundRecoveryIndexes from "./Migrations/099_BackgroundRecoveryIndexes.ts";
import WorkflowMailSender from "./Migrations/117_WorkflowMailSender.ts";
import WorkflowOpenedRunReceipts from "./Migrations/122_WorkflowOpenedRunReceipts.ts";

const FORK_NAME = "TranscriptSearchIndexes";

// Fork builds recorded TranscriptSearchIndexes as 99, 117 and 122 before upstream claimed each id.
const claimed = [
  [99, "BackgroundRecoveryIndexes", BackgroundRecoveryIndexes],
  [117, "WorkflowMailSender", WorkflowMailSender],
  [122, "WorkflowOpenedRunReceipts", WorkflowOpenedRunReceipts],
] as const;

/** The history as it reads once the fork's rows are reconciled. */
export const reconciledForkHistory = <Row extends { readonly id: number; readonly name: string }>(
  recorded: ReadonlyArray<Row>,
): ReadonlyArray<Row> =>
  recorded.map((row) => {
    if (row.name !== FORK_NAME) return row;
    const upstream = claimed.find(([id]) => id === row.id);
    return upstream === undefined ? row : { ...row, name: upstream[1] };
  });

/** Runs upstream's migration for each id the fork had taken, and records its name. */
export const reconcileForkMigrationIds = Effect.fn("reconcileForkMigrationIds")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  for (const [id, name, migration] of claimed) {
    if (throughId !== undefined && id > throughId) continue;
    const forkRow = sql`
      SELECT name FROM effect_sql_migrations WHERE migration_id = ${id} AND name = ${FORK_NAME}
    `;
    // Read first so a database with nothing to reconcile never takes the write lock.
    if ((yield* forkRow).length === 0) continue;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* forkRow).length === 0) return;
        yield* migration;
        yield* sql`UPDATE effect_sql_migrations SET name = ${name} WHERE migration_id = ${id}`;
      }),
    );
  }
});
