export const archiveDays = [30, 90, 365, 1095, 1825, 3650];
export const dayMs = 86400000;
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
export const archiveStart = (days, now) => utcDay(now - (days - 1) * dayMs);

function bucket(day, granularity) {
  if (granularity === 'day') return day;
  if (granularity === 'week') {
    const date = new Date(day);
    return utcDay(+date - ((date.getUTCDay() + 6) % 7) * dayMs);
  }
  return day.slice(0, 8) + (granularity === 'biweek' && day.slice(8) > '15' ? '16' : '01');
}

export function aggregateArchive(id, days, rows, now = Date.now()) {
  const granularity = days <= 90 ? 'day' : days <= 365 ? 'week' : days <= 1095 ? 'biweek' : 'month';
  const start = archiveStart(days, now);
  const end = utcDay(now);
  const groups = new Map();
  let totalDays = 0,
    sinceDay = null;
  for (const [date, samples, probes] of rows) {
    if (date < start || date > end) continue;
    sinceDay ??= date;
    totalDays++;
    const day = bucket(date, granularity);
    if (!groups.has(day)) groups.set(day, { day, timestamp: Date.parse(day), samples: 0, values: new Map() });
    const group = groups.get(day);
    group.samples += samples;
    for (const [key, [avg, peak, loss]] of Object.entries(probes)) {
      const acc = group.values.get(key) || { sum: 0, count: 0, peak: 0, loss: 0, days: 0 };
      if (avg > 0) {
        acc.sum += avg;
        acc.count++;
        acc.peak = Math.max(acc.peak, peak);
      }
      acc.loss += loss;
      acc.days++;
      group.values.set(key, acc);
    }
  }
  const points = Array.from(groups.values(), ({ values, ...point }) => {
    for (const [key, acc] of values) {
      point['ping_' + key] = acc.count ? Math.round(acc.sum / acc.count) : null;
      point['ping_' + key + '_max'] = acc.peak || null;
      point['loss_' + key] = Math.round(acc.loss / acc.days) / 10;
    }
    return point;
  });
  return { id, days, granularity, sinceDay, totalDays, generatedAt: new Date(now).toISOString(), points };
}
