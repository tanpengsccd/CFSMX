import fs from 'fs-extra';
import path from 'node:path';
import { createHash } from 'node:crypto';
export function generateVisitorManifest(distDir) {
  const graph = fs.readJsonSync(path.join(distDir, '.vite/manifest.json'));
  const files = new Set(),
    seen = new Set();
  function visit(key) {
    if (
      /admin/i.test(graph[key].file) ||
      seen.has(key) ||
      /src\/frontend\/(views\/AdminConsole\.vue|components\/admin\/)/.test(key)
    )
      return;
    seen.add(key);
    const item = graph[key];
    for (const file of [item.file, ...(item.css || []), ...(item.assets || [])]) files.add(file);
    for (const dep of [...(item.imports || []), ...(item.dynamicImports || [])]) visit(dep);
  }
  visit('index.html');
  for (const dir of ['flags', 'os-icons', 'files', 'mikus', 'static/files']) {
    const root = path.join(distDir, dir);
    if (fs.existsSync(root))
      for (const name of fs.readdirSync(root, { recursive: true })) {
        if (fs.statSync(path.join(root, name)).isFile()) files.add(dir + '/' + name);
      }
  }
  for (const file of ['favicon.ico', 'favicon.png', 'manifest.json', 'static/favicon.png']) {
    if (fs.existsSync(path.join(distDir, file))) files.add(file);
  }
  const types = {
    js: 'application/javascript; charset=utf-8',
    mjs: 'application/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8',
    html: 'text/html; charset=utf-8',
    json: 'application/json',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    ico: 'image/x-icon',
    woff2: 'font/woff2',
    woff: 'font/woff',
    gif: 'image/gif',
    ttf: 'font/ttf',
    avif: 'image/avif',
  };
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const excluded =
    /(^|\/)(?:dashboard\.html|index\.html|_headers|install.*\.(?:sh|ps1)|uninstall\..*|cf-server-monitor\.ps1|install-agent\..*\.txt|.*\.map|\.vite\/.*)$/i;
  const entries = [...files]
    .sort()
    .filter((file) => !excluded.test(file))
    .map((file) => {
      const bytes = fs.readFileSync(path.join(distDir, file));
      return {
        path: file,
        contentType: types[file.split('.').pop().toLowerCase()] || 'application/octet-stream',
        sha256: digest(bytes),
        size: bytes.length,
      };
    });
  fs.writeJsonSync(path.join(distDir, 'static/visitor-manifest.json'), {
    version: 1,
    buildHash: digest(entries.map((f) => f.path + ':' + f.sha256).join('\n')),
    generatedAt: new Date().toISOString(),
    files: entries,
  });
  fs.removeSync(path.join(distDir, '.vite'));
}
