import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Fork: the transcript search index, kept outside the migration ledger. Upstream claimed every
 * id the fork recorded it under (99, 117, 122), so it is created here after migrations instead.
 * `+type` keeps the planner from choosing it for other `type =` lookups.
 */
export const ensureTranscriptSearchIndexes = Effect.fn("ensureTranscriptSearchIndexes")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DROP INDEX IF EXISTS orchestration_v2_transcript_search_idx`;
    yield* sql`
      CREATE INDEX IF NOT EXISTS orchestration_v2_transcript_search_type_idx
      ON orchestration_v2_projection_turn_items(+type, updated_at, turn_item_id)
    `;
  },
);
