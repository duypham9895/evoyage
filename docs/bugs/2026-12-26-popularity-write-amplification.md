# Popularity aggregation timeout / issue #283

## Diagnosis

- The scheduled HTTP function shared a fixed runtime limit across one full
  heatmap upsert, observation retention, multiple cache prunes and freshness.
- Read-only diagnostics isolated the unconditional full-table upsert as the
  dominant cost. Most cells were unchanged; rewriting wall-clock timestamps
  caused unnecessary MVCC updates, index churn and WAL. Hash aggregation also
  spilled to disk. The final retention steps could push the run past its limit.
- The source column is UTC timestamp without time zone; the old SQL interpreted
  it as Vietnam local time. UTC Friday 17:00 must map to Saturday 00:00 VN.
- Existing status-change observations are not unbiased samples of occupancy.
  Keep the current prediction threshold. A future product change must use
  cadence-aware or time-weighted evidence, validate coverage and calibrate
  confidence rather than just lower the threshold.

## Changes

- Compute source cells once in a materialized CTE and prefilter unchanged rows
  before INSERT; conflict predicate also prevents redundant updates under races.
- Cell updatedAt now records latest source observation (UTC), so a healthy no-op
  is legitimate. Distinguish cellsComputed from rowsWritten; do not expose
  retained data older than 60 days. Use an xact advisory lock for HTTP fallback
  and direct runner. A stale or empty snapshot cannot publish or reconcile.
- Scheduled workflow connects directly through existing DATABASE_URL (same
  approach as poller). Separate cache/observation retention workflow batches
  each DELETE, preserves raw 90d retention and keeps derived 90-day grace after
  expiry (150 days from last source observation). Route remains authenticated
  fallback without pruning.
- Both workflows use the same serial concurrency group and main-only jobs.
  Logs include actual material writes, cells computed, durations and failures.

## Rollout / verification

1. Review and merge after unit, integration (isolated PostgreSQL engine),
   lint/type/build/CI checks.
2. Before the first manual run, verify the source is fresh, current DB has
   a recoverable backup, and no legacy cells meet the prediction threshold.
   Run "Aggregate Station Popularity" on main with reconcile_legacy=true once
   to atomically re-key all active derived cells and remove obsolete legacy
   cells. Only this explicit mode deletes cells not in the complete fresh
   snapshot. It never deletes raw observations. Keep flag false thereafter.
3. Confirm counts/UTC-to-VN sample, final table matches a full read-only
   corrected snapshot, run duration (no timeout), second same-snapshot run
   writes zero. Confirm independent retention job, no errors, no stale
   prediction, 7 consecutive healthy scheduled runs before closing #283.
4. If rollback is needed before re-key, revert this PR. After re-key, roll
   forward rather than run the old incorrect-timezone SQL; raw observations
   remain authoritative and can regenerate derived cells. Do not blindly rerun
   production jobs when the input feed is stale.

No database schema change or new paid infrastructure is needed.
