import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase, saveMetricsHistory } from '../src/database/schema.js';
import { readState } from '../src/services/latencyArchive.js';
import { dayMs } from '../src/shared/latencyArchiveRollup.js';
import { inspectD1Storage } from '../src/services/d1StorageGuard.js';

test('周日按三天回填，归档至周六后只轮换一次', async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response()}}',
    d1Databases: { DB: 'rotation' },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await initDatabase(db);
  await db.prepare("INSERT INTO servers(id,name,history_partition_id,is_hidden) VALUES ('demo','demo',1,'0')").run();
  const now = Date.parse('2026-12-20T00:00:00Z');
  for (let i = 0; i <= 7; i++)
    await saveMetricsHistory(db, 'demo', 1, { ping_ct: 20, loss_ct: 0 }, '', now - i * dayMs);
  t.mock.timers.enable({ apis: ['Date'], now });
  const tick = () => worker.scheduled({ cron: '0 * * * *' }, { DB: db }, {});
  const marker = () => readState(db, 'history_rotation:2026-12-20', null);
  for (const n of [0, 0, 2, 5]) {
    await tick();
    assert.equal(await marker(), null);
    assert.equal((await inspectD1Storage(db)).archiveRows, n);
    t.mock.timers.tick(3600000);
  }
  await tick();
  assert.deepEqual(await marker(), { rotatedAt: now + 4 * 3600000 });
  assert.equal((await inspectD1Storage(db)).archiveRows, 7);
  t.mock.timers.tick(3600000);
  await tick();
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM metrics_history_old').first()).n, 8);
});
