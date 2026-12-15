import type { GatewayConfig } from './rpc-client';

const REL_IMPORT_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"])(\.\.?\/[^'"]+)\2/g;

function resolveRel(base: string, spec: string): string {
  const parts = base.split('/').slice(0, -1);
  for (const s of spec.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') parts.pop();
    else parts.push(s);
  }
  return parts.join('/');
}

/**
 * CSP-resilient ESM loader for Apogee gateway assets.
 * Tries native `import()` first; falls back to authenticated `fetch()` + recursive `blob:`
 * rewriting for relative chunk imports (`./`, `../`) without unsafe dynamic sinks.
 */
export class GatewayModuleLoader {
  private readonly cfg: GatewayConfig;
  private readonly blobs = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<string>>();
  private useBlob = false;

  constructor(cfg: GatewayConfig) {
    this.cfg = cfg;
  }

  assetUrl(path: string): string {
    const clean = path.replace(/^\/+/, '');
    return `${this.cfg.origin}/assets/${clean}?token=${encodeURIComponent(this.cfg.token)}&v=${this.cfg.epoch}`;
  }

  async load<T = Record<string, unknown>>(assetPath: string): Promise<T> {
    const clean = assetPath.replace(/^\/+/, '');
    if (!this.useBlob) {
      try {
        return (await import(/* @vite-ignore */ this.assetUrl(clean))) as T;
      } catch (err) {
        console.warn(`[Apogee/Loader] fallback to Blob ESM for '${clean}':`, err);
        this.useBlob = true;
      }
    }
    return (await import(/* @vite-ignore */ (await this.blobFor(clean, new Set())))) as T;
  }

  private async blobFor(path: string, seen: Set<string>): Promise<string> {
    const hit = this.blobs.get(path);
    if (hit) return hit;
    const pending = this.inflight.get(path);
    if (pending) return pending;

    const task = (async () => {
      const res = await fetch(this.assetUrl(path), { headers: { 'X-Apogee-Token': this.cfg.token } });
      if (!res.ok) throw new Error(`asset '${path}' HTTP ${res.status}`);
      const src = await res.text();
      const map = new Map<string, string>();
      seen.add(path);
      try {
        for (const m of src.matchAll(REL_IMPORT_RE)) {
          const spec = m[3];
          if (!spec || map.has(spec)) continue;
          const dep = resolveRel(path, spec);
          map.set(spec, seen.has(dep) ? this.assetUrl(dep) : await this.blobFor(dep, seen));
        }
      } finally {
        seen.delete(path);
      }
      const out = map.size
        ? src.replace(REL_IMPORT_RE, (f, p: string, q: string, s: string) =>
            map.has(s) ? `${p}${q}${map.get(s)}${q}` : f
          )
        : src;
      return URL.createObjectURL(new Blob([out], { type: 'text/javascript' }));
    })();

    this.inflight.set(path, task);
    try {
      const url = await task;
      this.blobs.set(path, url);
      return url;
    } finally {
      this.inflight.delete(path);
    }
  }

  dispose(): void {
    for (const url of this.blobs.values()) URL.revokeObjectURL(url);
    this.blobs.clear();
    this.inflight.clear();
  }
}
