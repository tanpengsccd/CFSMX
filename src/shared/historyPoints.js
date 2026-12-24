export const LONG_HISTORY_POINT_OPTIONS = [60, 120, 180, 240];
export const DEFAULT_LONG_HISTORY_POINTS = 120;

export function normalizeLongHistoryPoints(value) {
  const points = Number(value);
  return String(
    LONG_HISTORY_POINT_OPTIONS.includes(points)
      ? points
      : DEFAULT_LONG_HISTORY_POINTS
  );
}
