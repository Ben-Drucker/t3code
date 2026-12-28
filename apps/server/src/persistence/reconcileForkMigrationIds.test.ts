import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { checkMigrationHistory, migrationManifest, runMigrations } from "./Migrations.ts";
import { ensureTranscriptSearchIndexes } from "./ensureTranscriptSearchIndexes.ts";

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly id: number; readonly name: string }>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
});

const assertUpgraded = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  assert.deepStrictEqual(
    (yield* history).map((row) => [row.id, row.name] as const),
    migrationManifest,
  );
  const objects = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE name IN ('workflow_opened_run_receipts', 'orchestration_v2_transcript_search_type_idx')
    ORDER BY name
  `;
  assert.deepStrictEqual(
    objects.map((row) => row.name),
    ["orchestration_v2_transcript_search_type_idx", "workflow_opened_run_receipts"],
  );
  assert.deepStrictEqual(yield* runMigrations(), []);
});

/** A database as a fork build left it, with its index recorded under `id`. */
const seedFork = (id: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: id - 1 });
    yield* ensureTranscriptSearchIndexes();
    yield* sql`
      INSERT INTO effect_sql_migrations (migration_id, name)
      VALUES (${id}, 'TranscriptSearchIndexes')
    `;
  });

const memory = Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }));

describe("fork migration id reconciliation", () => {
  it.effect.each([99, 117, 122])("upgrades a database that recorded the fork's %s", (id) =>
    Effect.gen(function* () {
      yield* seedFork(id);
      assert.isUndefined(checkMigrationHistory(yield* history).reason);
      const applied = yield* runMigrations();
      assert.strictEqual(applied[0]?.[0], id + 1);
      yield* assertUpgraded;
    }).pipe(memory),
  );

  it.effect("sets up a clean database", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      yield* assertUpgraded;
    }).pipe(memory),
  );

  it.effect("upgrades a database an upstream build wrote", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 122 });
      yield* runMigrations();
      yield* assertUpgraded;
    }).pipe(memory),
  );

  it.effect("keeps the fork's row when upstream's migration fails", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedFork(122);
      yield* sql`CREATE TABLE workflow_opened_run_receipts (blocker TEXT)`;
      assert.isTrue((yield* Effect.exit(runMigrations()))._tag === "Failure");
      assert.deepStrictEqual((yield* history).at(-1), { id: 122, name: "TranscriptSearchIndexes" });
    }).pipe(memory),
  );
});
