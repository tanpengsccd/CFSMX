const SPARSE_HISTORY_MIN_HOURS = 1;

export function shouldUseSparseHistorySampling(queryHours) {
  return queryHours > SPARSE_HISTORY_MIN_HOURS;
}

function buildSampleJsonExpression(tableName, jsonColumns, sampleOrder) {
  return `(
    SELECT json_object(${jsonColumns})
    FROM ${tableName}
    WHERE id >= ranges.start_id
      AND id < ranges.end_id
    ORDER BY id ${sampleOrder}
    LIMIT 1
  )`;
}

export function buildSparseHistoryQuery({
  columns,
  queryStart,
  queryEnd,
  firstRangeEnd,
  intervalMs,
  idPrefix,
  oldTableExists,
  tableBoundary,
  oldEnd = tableBoundary,
  pendingRotation = false,
  sampleOrder = 'ASC'
}) {
  const columnList = columns.split(',').map(column => column.trim()).filter(Boolean);
  const jsonColumns = ['timestamp', ...columnList]
    .flatMap(column => [`'${column}'`, column])
    .join(', ');
  const normalizedSampleOrder = String(sampleOrder).toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
  const bindValues = [
    queryStart,
    firstRangeEnd,
    intervalMs,
    queryEnd,
    queryEnd,
    idPrefix,
    idPrefix
  ];
  const currentSample = buildSampleJsonExpression('metrics_history', jsonColumns, normalizedSampleOrder);
  let sampleExpression = currentSample;

  if (oldTableExists && (oldEnd > tableBoundary || pendingRotation)) {
    // 每桶每表最多一次主键定位，按采样方向合并。相同主键仅保留当前表的一条。
    const candidate = (table, condition, priority) => `
      SELECT * FROM (
        SELECT id, json_object(${jsonColumns}) AS sample_json, ${priority} AS priority
        FROM ${table}
        WHERE id >= ranges.start_id AND id < ranges.end_id AND ${condition}
        ORDER BY id ${normalizedSampleOrder} LIMIT 1
      )`;
    sampleExpression = `(
      ${candidate('metrics_history_old', 'ranges.range_start < ?', 1)}
      UNION ALL
      ${candidate('metrics_history', 'ranges.range_end > ?', 0)}
      ORDER BY id ${normalizedSampleOrder}, priority LIMIT 1
    )`;
    sampleExpression = `(SELECT sample_json FROM ${sampleExpression})`;
    bindValues.push(oldEnd, pendingRotation ? 0 : tableBoundary);
  } else if (oldTableExists) {
    const oldSample = buildSampleJsonExpression('metrics_history_old', jsonColumns, normalizedSampleOrder);
    sampleExpression = `COALESCE(
        CASE WHEN ranges.range_start < ? THEN ${oldSample} END,
        CASE WHEN ranges.range_end > ? THEN ${currentSample} END
      )`;
    bindValues.push(tableBoundary, tableBoundary);
  }

  return {
    sql: `
      WITH RECURSIVE sample_ranges(range_start, range_end) AS (
        SELECT ?, ?
        UNION ALL
        SELECT
          range_end,
          MIN(range_end + ?, ?)
        FROM sample_ranges
        WHERE range_end < ?
      ),
      id_ranges AS (
        SELECT
          range_start,
          range_end,
          ? + CAST(
            substr(
              strftime(
                '%Y%m%d%H%M%S',
                CAST(range_start / 1000 AS INTEGER),
                'unixepoch'
              ),
              3
            ) AS INTEGER
          ) AS start_id,
          ? + CAST(
            substr(
              strftime(
                '%Y%m%d%H%M%S',
                CAST(range_end / 1000 AS INTEGER),
                'unixepoch'
              ),
              3
            ) AS INTEGER
          ) AS end_id
        FROM sample_ranges
      )
      SELECT ${sampleExpression} AS sample_json
      FROM id_ranges AS ranges
      ORDER BY ranges.range_start ASC
    `,
    bindValues
  };
}
