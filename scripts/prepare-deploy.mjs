import { readFileSync, writeFileSync } from 'node:fs';

// 复用仓库绑定和迁移配置，单独生成 CI 副本。替换函数避免 $ 被解释为替换指令。
const { D1_DATABASE_ID, API_USER_NAME = '', CORS_ALLOWED_ORIGINS = '' } = process.env;
if (!D1_DATABASE_ID) throw new Error('缺少 D1_DATABASE_ID');
const base = readFileSync('wrangler.toml', 'utf8');
const database = /^database_name = "server-monitor-db"$/m;
if (!/^name = "cf-server-monitor"$/m.test(base) || !database.test(base)) throw new Error('部署模板不匹配');
const quote = value => JSON.stringify(value).replace(/\x7f/g, '\\u007f');
const config = base.replace(database, line => line + '\ndatabase_id = ' + quote(D1_DATABASE_ID));
writeFileSync('wrangler.ci.toml', config + '\n[vars]\nAPI_USER_NAME = ' + quote(API_USER_NAME) +
  '\nCORS_ALLOWED_ORIGINS = ' + quote(CORS_ALLOWED_ORIGINS) + '\n', { mode: 0o600 });
