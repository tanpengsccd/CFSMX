import { normalizeLongHistoryPoints } from './historyPoints.js';
import { estimateStaticWrites } from './staticVisitor.js';

const limits = {
  workersRequests: 100000, rowsRead: 5000000, rowsWritten: 100000, d1Bytes: 500 * 1048576,
  durableObjectsRequests: 100000, durableObjectsDuration: 13000, classA: 1000000,
  classB: 10000000, r2Bytes: 10000000000
};

// 以 HTTP 心跳为基线，每次读节点、写快照和历史。归档每天按主键区间读取一次。
export function estimateQuota(settings, actualServerCount = settings.actualServerCount, publicServerCount = actualServerCount) {
  const n = Math.max(0, Math.floor(Number(actualServerCount) || 0));
  const visible = Math.min(n, Math.max(0, Number(publicServerCount) || 0));
  const reports = Math.ceil(settings.dailyReports ?? (n * 86400 / Math.max(1, Number(settings.report_interval) || 60)));
  const mode = settings.visitor_host_mode || (settings.visitor_only_hosts ? 'dedicated' : 'follow_admin');
  const active = mode === 'dedicated' && settings.static_visitor_mode === 'static' &&
    settings.static_visitor_enabled === 'true';
  const writes = active ? estimateStaticWrites(settings, visible) : null;
  const snapshots = writes ? writes.serversWrites / 30 : 0;
  const history = writes ? writes.historyWrites / 30 : 0;
  const points = Number(normalizeLongHistoryPoints(settings.long_history_points));
  const archiveWrites = history ? writes.shardCount * 30 : 0;
  const archiveGrowthBytes = n * 3650 * 384;
  const values = {
    workersRequests: reports, rowsRead: Math.ceil(2 * reports + snapshots * visible + history * (visible / (writes?.shardCount || 1)) * points),
    rowsWritten: Math.ceil(2 * reports + n + snapshots + history),
    d1Bytes: Number(settings.dbBytes || 0) + archiveGrowthBytes,
    durableObjectsRequests: reports, durableObjectsDuration: Math.ceil(reports * 0.01 * 0.125),
    archiveWrites, classA: (writes?.total || 0) + archiveWrites
  };
  return { actualServerCount: n, publicServerCount: visible, archiveGrowthBytes, limits, ...values };
}

export function quotaNoiseFloor(key) {
  return key === 'rowsRead' ? 150000 : key === 'workersRequests' ? 5000 : 1000;
}

export function quotaAnomaly(key, used, expected, limit = limits[key]) {
  if (!Number.isFinite(used) || !(limit > 0)) return null;
  const ratio = used / limit;
  const excessive = used > quotaNoiseFloor(key) && used > expected * 2;
  if (ratio < 0.7 && !excessive) return null;
  return { key, used, expected, limit, ratio, level: ratio >= 0.85 ? 'critical' : 'warning',
    reason: excessive ? 'above_estimate' : 'quota' };
}

export function detectQuotaAnomalies(estimated, actual) {
  const alerts = [];
  for (const [key, limit] of Object.entries(limits)) {
    const alert = quotaAnomaly(key, actual[key], estimated[key], limit);
    if (alert) alerts.push(alert);
  }
  return alerts;
}

const classA = new Set(['ListBuckets','PutBucket','ListObjects','ListObjectsV2','PutObject','CopyObject','CompleteMultipartUpload',
  'CreateMultipartUpload','ListMultipartUploads','UploadPart','UploadPartCopy','ListParts','PutBucketEncryption',
  'PutBucketCors','PutBucketLifecycleConfiguration','LifecycleStorageTierTransition']);
const classB = new Set(['HeadBucket','HeadObject','GetObject','GetBucketEncryption','GetBucketLocation','GetBucketCors',
  'GetBucketLifecycleConfiguration','UsageSummary']);

export function parseR2Usage(account, bucketName) {
  const empty = () => ({ classA: 0, classB: 0, storageBytes: 0, objectCount: 0 });
  const usage = { ...empty(), bucket: { bucketName, ...empty() },
    limits: { classA: limits.classA, classB: limits.classB, storageBytes: limits.r2Bytes } };
  for (const { dimensions: d, sum } of account.r2OperationsAdaptiveGroups || []) {
    const key = classA.has(d.actionType) ? 'classA' : classB.has(d.actionType) ? 'classB' : null;
    if (!key) continue;
    usage[key] += Number(sum.requests);
    if (d.bucketName === bucketName) usage.bucket[key] += Number(sum.requests);
  }
  const latest = new Map();
  for (const { dimensions: d, max } of account.r2StorageAdaptiveGroups || []) {
    if (!latest.has(d.bucketName) || latest.get(d.bucketName).datetime < d.datetime)
      latest.set(d.bucketName, { ...max, datetime: d.datetime });
  }
  for (const [name, row] of latest) {
    const bytes = Number(row.payloadSize || 0) + Number(row.metadataSize || 0);
    usage.storageBytes += bytes;
    usage.objectCount += Number(row.objectCount || 0);
    if (name === bucketName) Object.assign(usage.bucket, { storageBytes: bytes, objectCount: Number(row.objectCount || 0), datetime: row.datetime });
  }
  return usage;
}
