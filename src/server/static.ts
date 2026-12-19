import fs from 'node:fs/promises';
import path from 'node:path';
import type http from 'node:http';
import { setSecurityHeaders } from './security.js';

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export async function serveStaticOrSpa(
  res: http.ServerResponse,
  pathname: string,
  staticRoot: string,
): Promise<void> {
  if (pathname === '/robots.txt') {
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    });
    res.end('User-agent: *\nDisallow: /\n');
    return;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    setSecurityHeaders(res);
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    setSecurityHeaders(res);
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const resolvedRoot = path.resolve(staticRoot);
  const relPath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const candidate = path.resolve(resolvedRoot, relPath);

  if (!candidate.startsWith(resolvedRoot + path.sep) && candidate !== resolvedRoot) {
    setSecurityHeaders(res);
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(candidate);
    if (stat.isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      const mime = MIME_MAP[ext] ?? 'application/octet-stream';
      const data = await fs.readFile(candidate);
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control':
          ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      });
      res.end(data);
      return;
    }
  } catch {
    // 非静态文件则回退到 SPA index.html
  }

  // 对缺失的 /assets/* 或显式带扩展名的资源返回 404，避免误返 HTML
  if (path.extname(relPath)) {
    setSecurityHeaders(res);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  try {
    const indexHtml = await fs.readFile(path.join(resolvedRoot, 'index.html'));
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
    });
    res.end(indexHtml);
  } catch {
    setSecurityHeaders(res);
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend build not found. Run "npm run build" first.');
  }
}
