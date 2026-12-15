'use strict';

// Neon HTTP transactions run these statements on one PostgreSQL connection.
// Only aggregates and a random browser ID digest survive the retry window.
const history = require('./stats-history.json');
const schema = [
  'SELECT pg_advisory_xact_lock(1286502891)',
  `CREATE TABLE IF NOT EXISTS blog_counts (
    scope text PRIMARY KEY,
    pv bigint NOT NULL DEFAULT 0 CHECK (pv >= 0),
    uv bigint NOT NULL DEFAULT 0 CHECK (uv >= 0),
    prior_pv bigint NOT NULL DEFAULT 0 CHECK (prior_pv >= 0)
  )`,
  'CREATE TABLE IF NOT EXISTS blog_visitors (digest text PRIMARY KEY)',
  `CREATE TABLE IF NOT EXISTS blog_events (
    event_id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now()
  )`,
  'CREATE INDEX IF NOT EXISTS blog_events_age ON blog_events (created_at)'
];

const increment = `
  WITH accepted AS (
    INSERT INTO blog_events(event_id) VALUES ($1::uuid)
    ON CONFLICT DO NOTHING RETURNING 1
  ), first_seen AS (
    INSERT INTO blog_visitors(digest) SELECT $2::text FROM accepted
    ON CONFLICT DO NOTHING RETURNING 1
  ), delta AS (
    SELECT '@site' AS scope, (SELECT count(*) FROM first_seen) AS uv FROM accepted
    UNION ALL
    SELECT $3::text, 0 FROM accepted WHERE $3::text IS NOT NULL
  )
  INSERT INTO blog_counts(scope, pv, uv)
  SELECT scope, 1, uv FROM delta ORDER BY scope
  ON CONFLICT (scope) DO UPDATE SET
    pv = blog_counts.pv + EXCLUDED.pv, uv = blog_counts.uv + EXCLUDED.uv`;

// Bounded cleanup keeps even a low-volume blog independent of a cron job.
const cleanup = `
  DELETE FROM blog_events WHERE event_id IN (
    SELECT event_id FROM blog_events WHERE created_at < now() - interval '24 hours'
    ORDER BY created_at LIMIT 32 FOR UPDATE SKIP LOCKED
  )`;

const selectCounts = `
  SELECT coalesce(max(uv) FILTER (WHERE scope = '@site'),0)::text AS "siteUv",
    coalesce(max(pv + prior_pv) FILTER (WHERE scope = '@site'),0)::text AS "sitePv",
    CASE WHEN $1::text IS NOT NULL THEN
      coalesce(max(pv + prior_pv) FILTER (WHERE scope = $1::text),0)::text END AS "postPv"
  FROM blog_counts WHERE scope IN ('@site', $1::text)`;

const bootstrap = [
  ...schema.map(sql => [sql, []]),
  [`INSERT INTO blog_counts(scope, prior_pv)
    SELECT key, value::bigint FROM jsonb_each_text($1::jsonb)
    ON CONFLICT DO NOTHING`, [JSON.stringify({ '@site': history.sitePv, ...history.posts })]]
];

async function readOrCount(run, post, event) {
  const queries = [[selectCounts, [post]]];
  if (event) queries.unshift([cleanup, []], [increment, [event.id, event.digest, post]]);
  let results;
  try {
    results = await run(queries);
  } catch (error) {
    if (error.code !== '42P01') throw error;
    // First use of a new Neon database. The failed transaction was rolled back.
    results = await run([...bootstrap, ...queries]);
  }
  return results.at(-1)[0];
}

async function setBaselines(run, entries) {
  const seed = `INSERT INTO blog_counts(scope, prior_pv)
    SELECT key, value::bigint FROM jsonb_each_text($1::jsonb) ORDER BY key
    ON CONFLICT (scope) DO UPDATE SET prior_pv = EXCLUDED.prior_pv`;
  await run([...bootstrap, [seed, [JSON.stringify(entries)]]]);
}

function neonRunner(url) {
  const { neon } = require('@neondatabase/serverless');
  const sql = neon(url);
  return queries => sql.transaction(
    queries.map(([text, params]) => sql.query(text, params)),
    { fetchOptions: { signal: AbortSignal.timeout(10000) } }
  );
}

module.exports = { readOrCount, setBaselines, neonRunner };
