import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

// 根路径必须先经 Worker 的 Host 校验，避免 Static Assets 直接返回安装入口。
export function stageAgentWrappers(dist) {
  const files = join(dist, 'static', 'files');
  mkdirSync(files, { recursive: true });
  for (const name of ['install-agent.sh', 'install-agent.ps1']) {
    renameSync(join(dist, name), join(files, name + '.txt'));
  }
}
