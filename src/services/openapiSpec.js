import { securityPaths, securityRead } from '../handlers/security.js';
import { staticPaths, isStaticRead } from './staticActions.js';
import { CURRENT_VERSION } from '../utils/config.js';
import { STATIC_VISITOR_DEFAULTS } from '../shared/staticVisitor.js';

const string = { type: 'string' };
const boolean = { type: 'boolean' };
const count = { type: 'integer', minimum: 0 };
const offset = { ...count, default: 0 };
const dryRun = { ...boolean, default: false };
const strings = { type: 'array', items: string };
const jurisdiction = { ...string, enum: ['', 'eu', 'us'] };
const bucket = { ...string, pattern: '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$' };
const credentials = { cloudflare_token: { ...string, writeOnly: true }, cloudflare_account_id: string };
const object = (properties, required = []) => ({ type: 'object', properties, ...(required.length && { required }) });
const jsonContent = schema => ({ content: { 'application/json': { schema } } });
const response = (description, schema) => ({ description, ...jsonContent(schema) });
const success = data => response('成功', object({ ok: { const: true }, data }, ['ok', 'data']));
const recoveryFailures = { type: 'array', items: object({ resource: string, target: string, error: string }) };
const wafBackups = { type: 'array', items: object({
  id: count, createdAt: count, zoneId: string, zoneName: string, filename: string, snapshot: { type: 'object' }
}) };
const failure = (description, codes) => response(description, object({
  ok: { const: false },
  error: object({
    code: codes ? { ...string, enum: codes } : string, message: string, activationUrl: string,
    recoveryIncomplete: boolean, recoveryFailures, partialSuccess: boolean, retryable: boolean,
    appId: string, aud: string, details: object({ warnings: strings, wafBackups, recoveryIncomplete: boolean, recoveryFailures })
  }, ['code'])
}, ['ok', 'error']));
const conflict = failure('settings_conflict，刷新后重试', ['settings_conflict']);
const validation = failure('参数无效或上游操作失败，检查 error.code');
const plan = object({
  success: { const: true }, dryRun: boolean, hosts: strings, bucket, jurisdiction, warnings: strings,
  createBucket: boolean, workerDomainsReadable: boolean, wafBackups,
  zones: { type: 'array', items: object({ name: string, hosts: strings }, ['name', 'hosts']) },
  changes: { type: 'array', items: object({
    action: { ...string, enum: ['detach_worker_domain', 'keep', 'bind_r2'] },
    host: string, bound: boolean, deleteDns: count, deleteRoutes: count
  }) }
}, ['success', 'hosts', 'bucket', 'jurisdiction', 'zones', 'changes', 'warnings', 'wafBackups']);
const bindingCheck = object({ success: { const: true }, dryRun: { const: true }, bindingVersion: count },
  ['success', 'dryRun', 'bindingVersion']);
const staticResults = {
  static_visitor_provision: plan,
  static_visitor_rollback: plan,
  static_visitor_sync_assets: { oneOf: [bindingCheck, object({
    success: { const: true }, done: boolean, nextOffset: count, total: count, uploaded: count, buildHash: string
  }, ['success', 'done', 'nextOffset', 'total', 'uploaded', 'buildHash'])] },
  static_visitor_push_now: { oneOf: [bindingCheck, object({
    success: { const: true }, nextOffset: { type: ['integer', 'null'], minimum: 0 },
    target: string, static_visitor_last_config_hash: string, lastPushAt: { ...string, format: 'date-time' },
    lastHistorySlot: { type: ['integer', 'null'] }, lastAssetSyncAt: { type: ['string', 'null'] },
    lastBuildHash: string, lastError: string, lastErrorCode: string, consecutiveErrors: count, savedAt: count,
    serversCount: count, historyPushedCount: count, assetCount: count, bindingVersion: count,
    publishedHosts: strings, bucket, jurisdiction
  }, ['success', 'nextOffset', 'lastPushAt', 'serversCount', 'historyPushedCount', 'bindingVersion'])] }
};

const cloudflareInputs = {
  static_visitor_provision: {
    bucket: { ...bucket, default: STATIC_VISITOR_DEFAULTS.static_visitor_r2_bucket, description: '省略时沿用已保存的桶' },
    jurisdiction: { ...jurisdiction, default: STATIC_VISITOR_DEFAULTS.static_visitor_r2_jurisdiction, description: '省略时沿用已保存的管辖区' },
    edgeTtlSec: { oneOf: [{ type: 'integer', minimum: 10, maximum: 300 }, { ...string, pattern: '^0*([1-9][0-9]|[12][0-9]{2}|300)$' }],
      default: Number(STATIC_VISITOR_DEFAULTS.static_visitor_edge_ttl_sec), description: '省略时沿用已保存的边缘 TTL' },
    hosts: { oneOf: [string, { ...strings, minItems: 1, maxItems: 10 }], description: '域名数组或逗号串，省略时沿用游客域名' }
  },
  static_visitor_rollback: { restoreWorkerMode: { ...boolean, default: false, description: '默认仅解绑，传 true 尝试恢复 Worker' } },
  static_visitor_sync_assets: {
    offset, limit: { type: 'integer', minimum: 1, default: 16, description: '每批最多 20 个文件，剩余不超过 20 个时最多上传 16 个' },
    force: { ...boolean, default: false }, buildHash: { ...string, description: '首批可省略，续传使用前一批返回的构建哈希' }
  },
  static_visitor_push_now: { offset, includeHistory: { ...boolean, default: true }, includeArchive: { ...boolean, default: true } },
  cf_worker_domain_bind: { side: { enum: ['admin','visitor','agent'] }, hosts: { type: 'array', items: { type: 'string' } }, script: { type: 'string' } },
  cf_waf_backup_download: { backupId: { type: 'integer' } },
  cf_waf_restore: { backupId: { type: 'integer' }, backupJson: { oneOf: [{ type: 'object' }, { type: 'string' }] } },
};
const override = { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object',
  required: ['ref','description','action','expression'], properties: {
    ref: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,128}$' }, description: { type: 'string', maxLength: 500 },
    action: { enum: ['block','managed_challenge','js_challenge','challenge','skip','log'] },
    expression: { type: 'string', minLength: 1, maxLength: 4096 }
  }
} };
cloudflareInputs.cf_waf_preview = { customRulesOverride: override };
cloudflareInputs.cf_waf_apply = { customRulesOverride: override, confirmFullOverride: { type: 'boolean' } };

export function buildOpenApiSpec(origin = 'https://localhost:8787') {
  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'CFSMX Harness Asset Management API',
      version: CURRENT_VERSION,
      description: 'RESTful API v1 for AI Agent Harnesses and automation scripts to manage CFSMX server assets, private CMDB metadata, probe deployment commands, alerts, settings, and backups. Accepts cfsmx_* (and legacy cfsm_*) API tokens, and all authenticated responses include dual-track X-CFSMX-Token-Scope and legacy X-CFSM-Token-Scope headers ("read" or "full").'
    },
    servers: [{ url: origin }],
    security: [{ BearerAuth: [] }, { ApiKeyAuth: [] }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'API Token (cfsmx_... or legacy cfsm_...) or MCP_API_KEY'
        },
        ApiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'API Token (cfsmx_... or legacy cfsm_...) or MCP_API_KEY'
        }
      },
      headers: {
        TokenScopeHeader: {
          description: 'Effective scope of the authenticated principal ("read" or "full"). Included on every authenticated /api/v1/* response, including 304 Not Modified.',
          schema: { type: 'string', enum: ['read', 'full'] }
        }
      },
      schemas: {
        AssetMeta: {
          type: 'object',
          properties: {
            provider: { type: 'string', description: 'Cloud/VPS provider name' },
            instance_id: { type: 'string', description: 'Provider instance ID' },
            ssh_alias: { type: 'string', description: 'SSH config Host alias' },
            ssh_host: { type: 'string', description: 'Override SSH host/IP' },
            ssh_port: { type: 'integer', minimum: 1, maximum: 65535, default: 22 },
            ssh_user: { type: 'string', description: 'SSH username (e.g. root)' },
            panel_url: { type: 'string', description: 'Management panel URL (http/https)' },
            renewal_url: { type: 'string', description: 'Billing renewal URL (http/https)' },
            purpose: { type: 'string', description: 'Workload role or purpose' },
            extra: { type: 'object', additionalProperties: true, description: 'Custom key-value JSON metadata' },
            replace_extra: { type: 'boolean', description: 'When true on PATCH, replaces extra instead of merging keys' }
          }
        },
        ServerMutation: {
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: 100 },
            server_group: { type: 'string', maxLength: 64 },
            region: { type: 'string', maxLength: 16, description: 'ISO country/region code (e.g. US, HK, JP)' },
            tags: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
            add_tags: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
            remove_tags: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
            note: { type: 'string', maxLength: 500 },
            price: { type: 'string' },
            currency: { type: 'string' },
            billing_cycle: { type: 'string', enum: ['month', 'quarter', 'half_year', 'year', 'two_years', 'three_years', 'four_years', 'five_years'] },
            auto_renewal: { type: 'boolean' },
            expire_date: { type: 'string', description: 'YYYY-MM-DD' },
            traffic_limit: { type: 'string', description: 'Monthly quota in GB' },
            traffic_calc_type: { type: 'string', enum: ['total', 'ul', 'dl', 'max'] },
            traffic_alert_percent: { type: ['integer', 'null'], minimum: 0, maximum: 100 },
            traffic_overage_action: { type: 'string', enum: ['none', 'throttle', 'shutdown'], description: 'Provider policy when monthly quota is exhausted' },
            traffic_throttle_kbps: { type: ['integer', 'null'], minimum: 1, maximum: 10000000, description: 'Optional throttle speed in kb/s when traffic_overage_action is throttle' },
            reset_day: { type: 'integer', minimum: 0, maximum: 31 },
            interface: { type: 'string' },
            collect_interval: { type: 'integer', enum: [0, 1, 2, 5, 10] },
            report_interval: { type: 'integer', enum: [30, 60, 120, 180] },
            wss_report_interval: { type: 'integer', minimum: 1, maximum: 5 },
            connection_mode: { type: 'string', enum: ['auto', 'http'] },
            ping_mode: { type: 'string', enum: ['tcp', 'icmp'] },
            auto_update: { type: 'boolean' },
            offline_notify_disabled: { type: 'boolean' },
            is_hidden: { type: 'boolean' },
            custom_ct: { type: 'string' },
            custom_cu: { type: 'string' },
            custom_cm: { type: 'string' },
            custom_bd: { type: 'string' },
            node_1: { type: 'string' },
            node_2: { type: 'string' },
            node_3: { type: 'string' },
            node_4: { type: 'string' },
            rx_correction: { type: ['number', 'null'] },
            tx_correction: { type: ['number', 'null'] },
            asset_meta: { $ref: '#/components/schemas/AssetMeta' }
          }
        }
      }
    },
    paths: {
      '/api/v1/openapi.json': {
        get: {
          operationId: 'getOpenApiSpec', security: [], summary: '公开 OpenAPI 3.1 规范',
          responses: { '200': response('直接返回规范对象', { type: 'object', required: ['openapi', 'info', 'paths'] }) }
        }
      },
      '/api/v1/me': {
        get: {
          operationId: 'getCurrentPrincipal',
          summary: 'Inspect current authenticated principal metadata, scope, expiration, and capabilities (zero D1/DO overhead)',
          responses: {
            '200': {
              description: 'Authenticated principal identity and capabilities (Cache-Control: private, no-store)',
              headers: {
                'X-CFSMX-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' },
                'X-CFSM-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' }
              }
            }
          }
        }
      },
      '/api/v1/overview': {
        get: {
          operationId: 'getOverview',
          summary: 'Get fleet status, active alerts, expiring servers, and normalized billing run-rate',
          parameters: [
            { name: 'expiring_within_days', in: 'query', schema: { type: 'integer', default: 30 } },
            { name: 'include_do_health', in: 'query', schema: { type: 'boolean', default: false } }
          ],
          responses: {
            '200': {
              description: 'Fleet overview (includes weak ETag, Cache-Control: private, no-cache, and X-CFSMX-Token-Scope / X-CFSM-Token-Scope)',
              headers: {
                'X-CFSMX-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' },
                'X-CFSM-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' }
              }
            },
            '304': {
              description: 'Not Modified when If-None-Match matches the current weak ETag (includes X-CFSMX-Token-Scope / X-CFSM-Token-Scope)',
              headers: {
                'X-CFSMX-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' },
                'X-CFSM-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' }
              }
            }
          }
        }
      },
      '/api/v1/servers': {
        get: {
          operationId: 'listServers',
          summary: 'List and filter servers with live metrics, real IPs, and private CMDB asset_meta',
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string', enum: ['all', 'online', 'offline'] } },
            { name: 'group', in: 'query', schema: { type: 'string' } },
            { name: 'region', in: 'query', schema: { type: 'string' } },
            { name: 'tag', in: 'query', schema: { type: 'string' } },
            { name: 'provider', in: 'query', schema: { type: 'string' } },
            { name: 'purpose', in: 'query', schema: { type: 'string' } },
            { name: 'search', in: 'query', schema: { type: 'string' } },
            { name: 'expiring_within_days', in: 'query', schema: { type: 'integer' } },
            { name: 'compact', in: 'query', schema: { type: 'boolean', default: false } },
            { name: 'view', in: 'query', schema: { type: 'string', enum: ['card'] }, description: 'Card projection with core metrics, billing, three-net latency, and slim asset_meta (excludes asset_meta.extra, probe tuning, and probe_health)' },
            { name: 'include_ddns', in: 'query', schema: { type: 'boolean', default: false }, description: 'Inline per-server DDNS summary and include DDNS domains in search matching' },
            { name: 'live', in: 'query', schema: { type: 'boolean', default: false }, description: 'Overlay latest Worker/DO replay sample dynamic metrics without waking agents or creating WebSockets' },
            { name: 'refresh', in: 'query', schema: { type: 'boolean', default: false }, description: 'Bypass isolate server, latest metrics, CMDB, and DDNS caches' }
          ],
          responses: {
            '200': {
              description: 'Server list (includes weak ETag, Cache-Control: private, no-cache, and X-CFSMX-Token-Scope / X-CFSM-Token-Scope)',
              headers: {
                'X-CFSMX-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' },
                'X-CFSM-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' }
              }
            },
            '304': {
              description: 'Not Modified when If-None-Match matches the current weak ETag (includes X-CFSMX-Token-Scope / X-CFSM-Token-Scope)',
              headers: {
                'X-CFSMX-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' },
                'X-CFSM-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' }
              }
            }
          }
        },
        post: {
          operationId: 'createServer',
          summary: 'Create a server with full configuration, CMDB asset_meta, and optional probe install command',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/ServerMutation' },
                    {
                      type: 'object',
                      properties: {
                        include_install_command: { type: 'boolean', default: false },
                        install_options: { type: 'object' }
                      }
                    }
                  ]
                }
              }
            }
          },
          responses: { '201': { description: 'Created server' } }
        }
      },
      '/api/v1/servers/batch-patch': {
        post: {
          operationId: 'batchPatchServers',
          summary: 'Apply partial field or CMDB updates across multiple servers in one D1 batch',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ids'],
                  properties: {
                    ids: { type: 'array', items: { type: 'string' } },
                    patch: { $ref: '#/components/schemas/ServerMutation' },
                    add_tags: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
                    remove_tags: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
                    asset_meta: { $ref: '#/components/schemas/AssetMeta' }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Batch update result' } }
        }
      },
      '/api/v1/servers/batch-delete': {
        post: {
          operationId: 'batchDeleteServers',
          summary: 'Batch delete servers and their metrics/CMDB metadata (requires confirm=true)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ids', 'confirm'],
                  properties: {
                    ids: { type: 'array', items: { type: 'string' } },
                    confirm: { type: 'boolean' }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Batch delete result' } }
        }
      },
      '/api/v1/servers/order': {
        put: {
          operationId: 'reorderServers',
          summary: 'Update server display sort order',
          requestBody: { required: true, ...jsonContent({
            ...object({ ids: { ...strings, minItems: 1 }, orders: { ...strings, minItems: 1 } }),
            anyOf: [{ required: ['ids'] }, { required: ['orders'] }]
          }) },
          responses: { '200': success(object({ ordered_ids: strings, changed_count: count })) }
        }
      },
      '/api/v1/servers/{id}': {
        get: {
          operationId: 'getServer',
          summary: 'Get single server configuration, live metrics, real IPs, asset_meta, and optional DDNS configuration',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'include_ddns', in: 'query', schema: { type: 'boolean', default: false }, description: 'Attach per-server DDNS configuration and drift status (or null if unconfigured) via single-row lookup or warm cache' }
          ],
          responses: {
            '200': {
              description: 'Server detail',
              headers: {
                'X-CFSMX-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' },
                'X-CFSM-Token-Scope': { $ref: '#/components/headers/TokenScopeHeader' }
              }
            }
          }
        },
        patch: {
          operationId: 'patchServer',
          summary: 'Partially update server configuration and/or private CMDB asset_meta',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ServerMutation' } } }
          },
          responses: { '200': { description: 'Updated server' } }
        },
        delete: {
          operationId: 'deleteServer',
          summary: 'Delete a server, its history metrics, and CMDB metadata (requires confirm=true)',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'confirm', in: 'query', schema: { type: 'boolean' } }
          ],
          responses: { '200': { description: 'Deleted server' } }
        }
      },
      '/api/v1/servers/{id}/history': {
        get: {
          operationId: 'getServerHistory',
          summary: 'Query server time-series metrics history',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'hours', in: 'query', schema: { type: 'number', default: 24 } },
            { name: 'metrics', in: 'query', schema: { type: 'string', default: 'all' }, description: 'all, cpu, ram, disk, net, ping, loss, connections, or comma-separated columns' }
          ],
          responses: { '200': { description: 'Metrics history series' } }
        }
      },
      '/api/v1/servers/{id}/agent-command': {
        post: {
          operationId: 'generateServerAgentCommand',
          summary: 'Generate one-liner probe install or uninstall command for a server',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    mode: { type: 'string', enum: ['install', 'uninstall'], default: 'install' },
                    target_os: { type: 'string', enum: ['linux', 'docker', 'windows', 'mac'], default: 'linux' },
                    install_mode: { type: 'string', enum: ['current-user', 'cfsm-user'], default: 'current-user' },
                    gh_proxy: { type: 'string' },
                    version: { type: 'string' },
                    instance: { type: 'string' },
                    auto_update: { type: 'boolean' },
                    host: { type: 'string' }
                  }
                }
              }
            }
          },
          responses: { '200': { description: 'Generated probe command' } }
        }
      },
      '/api/v1/agent-command/auto-discovery': {
        post: {
          operationId: 'generateAutoDiscoveryCommand',
          summary: 'Generate auto-discovery probe installation command',
          requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } },
          responses: { '200': { description: 'Generated auto-discovery command' } }
        }
      },
      '/api/v1/settings': {
        get: {
          operationId: 'getSettings',
          summary: 'Read site, appearance, theme, and alert settings (secrets masked unless include_secrets=true)',
          parameters: [{ name: 'include_secrets', in: 'query', schema: { type: 'boolean', default: false } }],
          responses: { '200': { description: 'Site and appearance settings' } }
        },
        patch: {
          operationId: 'patchSettings',
          summary: 'Partially update site, appearance, theme, ping nodes, and alert rules',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
          responses: { '200': { description: 'Updated settings' }, '409': failure('rollback_required 或 settings_conflict', ['rollback_required', 'settings_conflict']),
            '422': failure('设置校验失败，包括 invalid_image_url 和域名冲突') }
        }
      },
      '/api/v1/notifications/test': {
        post: {
          operationId: 'sendTestNotification',
          summary: 'Send a test notification to a single channel (channel/channel_id) or concurrently to all enabled channels',
          requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } },
          responses: { '200': { description: 'Per-channel delivery results' } }
        }
      },
      '/api/v1/usage': {
        get: {
          operationId: 'getCloudflareUsage',
          summary: 'Query Cloudflare D1, Workers, and Durable Objects usage for today and yesterday',
          responses: { '200': success(object({ usage: { type: 'object' } })) }
        },
        post: {
          operationId: 'queryCloudflareUsage', summary: '使用可选 Token 和账户草稿查询用量（read）',
          requestBody: { required: false, ...jsonContent(object(credentials)) },
          responses: { '200': success(object({ usage: { type: 'object' } })), '400': failure('usage_query_failed') }
        }
      },
      '/api/v1/themes': {
        get: {
          operationId: 'listThemes',
          summary: 'Fetch CFSMX / official Theme Store catalog',
          responses: { '200': { description: 'Theme Store catalog' } }
        }
      },
      '/api/v1/backup/export': {
        get: {
          operationId: 'exportBackup',
          summary: 'Export servers, portable settings, and private CMDB asset_meta',
          responses: { '200': { description: 'Backup JSON bundle' } }
        }
      },
      '/api/v1/backup/import': {
        post: {
          operationId: 'importBackup',
          summary: 'Import servers, settings, and private CMDB asset_meta (supports upsert=true)',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: {
            includeCustomCode: { ...boolean, default: false, description: '仅在确认来源可信时显式导入自定义代码' }, upsert: { ...boolean, default: false },
            servers: { type: 'array', items: { type: 'object' } }, settings: { type: 'object' }, asset_meta: { type: 'object' }
          } } } } },
          responses: {
            '200': success(object({
              imported: count, updated: count, skipped: count, skipped_ids: strings, asset_meta_imported: count,
              settings_imported: object({ site_fields: count, appearance_fields: count, ignoredFields: strings })
            })),
            '409': conflict, '422': validation
          }
        }
      },
      '/api/v1/maintenance/upgrade-db': {
        post: {
          operationId: 'upgradeDatabase',
          summary: 'Run D1 database schema upgrade and ensure sidecar tables',
          responses: { '200': { description: 'Upgrade result' } }
        }
      },
      '/api/v1/maintenance/clear-history': {
        post: {
          operationId: 'clearHistory',
          summary: 'Drop and recreate metrics_history tables (requires confirm=true)',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'boolean' } } } } }
          },
          responses: { '200': { description: 'Clear history result' } }
        }
      },
      ...Object.fromEntries(Object.entries(securityPaths).map(([path, action]) => ['/api/v1' + path, {
        [securityRead(action) ? 'get' : 'post']: {
          operationId: action, summary: action + ' (full)',
          ...(action === 'cf_waf_backup_list' && { parameters: [{ name: 'zoneId', in: 'query', schema: string }] }),
          ...(!securityRead(action) && { requestBody: { content: { 'application/json': { schema: {
            type: 'object', properties: { dryRun, ...cloudflareInputs[action] }
          } } } } }),
          responses: { '200': { description: 'Cloudflare result' }, '422': validation,
            ...(['cf_access_sync', 'cf_access_remove'].includes(action) && { '409': conflict })
          }
        }
      }])),
      ...Object.fromEntries(Object.entries(staticPaths).map(([path, action]) => {
        const read = isStaticRead(action);
        return ['/api/v1' + path, { [read ? 'get' : 'post']: {
          operationId: action, summary: action + (read ? ' (read)' : ' (full)'),
          ...(!read && { requestBody: { required: action === 'latency_archive_prune', content: { 'application/json': { schema: action === 'latency_archive_prune' ? {
            type: 'object', required: ['retainYears'], properties: { retainYears: { type: 'integer', enum: [1,3,5,10] }, dryRun }
          } : { type: 'object', properties: { dryRun, ...cloudflareInputs[action] } } } } } }),
          responses: {
            '200': success(staticResults[action] || { type: 'object' }),
            ...(['static_visitor_provision', 'static_visitor_rollback'].includes(action) && { '409': conflict }),
            '422': staticResults[action] ? failure('静态发布校验或执行失败，含 invalid_option、rollback_required、binding_changed、static_not_provisioned 等') : validation
          }
        } }];
      })),
      '/api/v1/audit-logs': {
        get: {
          operationId: 'listAuditLogs',
          summary: 'List recent API/MCP mutation audit logs',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } },
            { name: 'action', in: 'query', schema: { type: 'string' } },
            { name: 'target_type', in: 'query', schema: { type: 'string' } }
          ],
          responses: { '200': { description: 'Audit logs' } }
        }
      },
      '/api/v1/ddns': {
        get: {
          operationId: 'listDdns',
          summary: 'List Cloudflare DDNS global status and per-server DNS rules/drift',
          responses: { '200': { description: 'DDNS overview' } }
        }
      },
      '/api/v1/servers/{id}/ddns': {
        put: {
          operationId: 'configureServerDdns',
          summary: 'Create or update per-server Cloudflare DDNS rule',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, ...jsonContent(object({
            enabled: boolean, domain: string, domains: { oneOf: [string, { ...strings, maxItems: 20 }] },
            record_types: { ...string, enum: ['A', 'AAAA', 'both'] }, proxied: boolean,
            ttl: { type: 'integer', oneOf: [{ const: 1 }, { minimum: 60, maximum: 86400 }] }, zone_id: string
          })) },
          responses: { '200': success(object({ server_id: string, server_name: string, config: { type: 'object' } })) }
        }
      },
      '/api/v1/ddns/sync': {
        post: {
          operationId: 'syncDdns',
          summary: 'Manually trigger Cloudflare DDNS sync for one or all enabled servers',
          requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } },
          responses: { '200': { description: 'DDNS sync results' } }
        }
      },
      '/api/v1/ddns/test': {
        post: {
          operationId: 'testDdnsConnection',
          summary: 'Verify Cloudflare DNS API Token permissions and accessible zones',
          requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } },
          responses: { '200': { description: 'Accessible Cloudflare zones' } }
        }
      },
      '/api/v1/cloudflare/token-check': {
        post: {
          operationId: 'checkCloudflareToken',
          summary: 'Run 12-dimension Cloudflare API Token capability check (full, optional local persistence) (zones, analytics, dns, turnstile, waf, workers_routes, r2, cache_rules, transform_rules, workersScripts, access, accessOrg) with allTwelvePassed',
          requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: {
            ...credentials, cf_dns_zone_id: string, cf_waf_zone_id: string, cf_waf_panel_hosts: string,
            visitor_only_hosts: string, persist: { ...boolean, default: false, description: '仅 full，布尔 true 且未演练时保存体检缓存与有效凭据草稿' }, dryRun
          } } } } },
          responses: { '400': failure('只读体检参数错误'), '409': conflict, '422': failure('持久化体检参数错误'),
            '200': { description: 'access:edit probes apps only. access_acct:read probes organizations only. Manual team domains are supported. Returns capabilities, allTwelvePassed, discoveredWorkerService, attachedWorkerDomains, zeroTrustActivated and accessTeamDomain' } }
        }
      }
    }
  };
  // 与主操作共用请求体、权限和响应，保持 operationId 唯一。
  for (const [path, source, method, operationId] of [
    ['servers/order', 'put', 'post', 'postServerOrder'],
    ['servers/{id}/ddns', 'put', 'patch', 'patchServerDdns'],
    ['servers/{id}', 'patch', 'put', 'putServer'],
    ['settings', 'patch', 'put', 'putSettings'],
  ]) {
    const operations = spec.paths['/api/v1/' + path];
    operations[method] = { ...operations[source], operationId };
  }
  return spec;
}
