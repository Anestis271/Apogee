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
  private readonly waitingOn = new Map<string, Set<string>>();
  private useBlob = false;
  private skipTokenHeader = false;
  private disposed = false;
  private generation = 0;

  constructor(cfg: GatewayConfig) {
    this.cfg = cfg;
  }

  assetUrl(path: string): string {
    const clean = path.replace(/^\/+/, '');
    return `${this.cfg.origin}/assets/${clean}?token=${encodeURIComponent(this.cfg.token)}&v=${this.cfg.epoch}`;
  }

  async load<T = Record<string, unknown>>(assetPath: string): Promise<T> {
    if (this.disposed) throw new Error('GatewayModuleLoader disposed');
    const clean = assetPath.replace(/^\/+/, '');
    const gen = this.generation;
    if (!this.useBlob) {
      try {
        return (await import(/* @vite-ignore */ this.assetUrl(clean))) as T;
      } catch (err) {
        if (this.disposed || gen !== this.generation) {
          throw new Error('GatewayModuleLoader disposed');
        }
        console.warn(`[Apogee/Loader] fallback to Blob ESM for '${clean}':`, err);
        this.useBlob = true;
      }
    }
    const blobUrl = await this.blobFor(clean, new Set(), gen);
    if (this.disposed || gen !== this.generation) {
      throw new Error('GatewayModuleLoader disposed');
    }
    return (await import(/* @vite-ignore */ blobUrl)) as T;
  }

  private wouldCycle(from: string, target: string): boolean {
    if (from === target) return true;
    const stack = [from];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const nexts = this.waitingOn.get(cur);
      if (!nexts) continue;
      if (nexts.has(target)) return true;
      for (const n of nexts) stack.push(n);
    }
    return false;
  }

  private async blobFor(path: string, seen: Set<string>, gen: number): Promise<string> {
    if (this.disposed || gen !== this.generation) {
      throw new Error('GatewayModuleLoader disposed');
    }
    const hit = this.blobs.get(path);
    if (hit) return hit;
    const pending = this.inflight.get(path);
    if (pending) return pending;

    const task = (async () => {
      const assetReqUrl = this.assetUrl(path);
      let res: Response;
      if (this.skipTokenHeader) {
        res = await fetch(assetReqUrl);
      } else {
        try {
          res = await fetch(assetReqUrl, { headers: { 'X-Apogee-Token': this.cfg.token } });
        } catch {
          if (this.disposed || gen !== this.generation) {
            throw new Error('GatewayModuleLoader disposed');
          }
          // Cross-origin loopback fetch with custom header triggers CORS preflight OPTIONS;
          // fall back to simple CORS GET authenticated via the per-boot query token.
          this.skipTokenHeader = true;
          res = await fetch(assetReqUrl);
        }
      }
      if (this.disposed || gen !== this.generation) {
        throw new Error('GatewayModuleLoader disposed');
      }
      if (!res.ok) throw new Error(`asset '${path}' HTTP ${res.status}`);
      const src = await res.text();
      if (this.disposed || gen !== this.generation) {
        throw new Error('GatewayModuleLoader disposed');
      }

      const map = new Map<string, string>();
      seen.add(path);
      try {
        for (const m of src.matchAll(REL_IMPORT_RE)) {
          const spec = m[3];
          if (!spec || map.has(spec)) continue;
          const dep = resolveRel(path, spec);
          if (seen.has(dep) || this.wouldCycle(dep, path)) {
            map.set(spec, this.assetUrl(dep));
            continue;
          }
          let edges = this.waitingOn.get(path);
          if (!edges) {
            edges = new Set();
            this.waitingOn.set(path, edges);
          }
          edges.add(dep);
          try {
            map.set(spec, await this.blobFor(dep, seen, gen));
          } finally {
            edges.delete(dep);
            if (edges.size === 0) this.waitingOn.delete(path);
          }
        }
      } finally {
        seen.delete(path);
      }

      if (this.disposed || gen !== this.generation) {
        throw new Error('GatewayModuleLoader disposed');
      }
      const out = map.size
        ? src.replace(REL_IMPORT_RE, (f, p: string, q: string, s: string) =>
            map.has(s) ? `${p}${q}${map.get(s)}${q}` : f
          )
        : src;
      const url = URL.createObjectURL(new Blob([out], { type: 'text/javascript' }));
      if (this.disposed || gen !== this.generation) {
        URL.revokeObjectURL(url);
        throw new Error('GatewayModuleLoader disposed');
      }
      return url;
    })();

    this.inflight.set(path, task);
    try {
      const url = await task;
      if (this.disposed || gen !== this.generation) {
        URL.revokeObjectURL(url);
        throw new Error('GatewayModuleLoader disposed');
      }
      this.blobs.set(path, url);
      return url;
    } finally {
      this.inflight.delete(path);
      this.waitingOn.delete(path);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    for (const url of this.blobs.values()) URL.revokeObjectURL(url);
    this.blobs.clear();
    this.inflight.clear();
    this.waitingOn.clear();
  }
}
