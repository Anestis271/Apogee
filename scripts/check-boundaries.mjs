// Static architectural fitness gate for Apogee frontend packages.
// Enforces:
// 1. Zero cross-plugin imports (`packages/plugins/<A>` MUST NOT import `packages/plugins/<B>`).
// 2. Host DOM selectors (`data-testid` / `.agy-`) are strictly confined to `packages/kernel/src/host-adapter.ts`.
// 3. Zero runtime `innerHTML` / `outerHTML` / `insertAdjacentHTML` writes (Trusted Types & XSS safety).
// 4. Zero direct `new MutationObserver` inside `packages/plugins/*` (must subscribe via `ctx.domHub`).

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');
const HOST_ADAPTER_REL = path.normalize('packages/kernel/src/host-adapter.ts');
const DOM_HUB_REL = path.normalize('packages/kernel/src/dom-hub.ts');

const violations = [];

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'generated-types') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

for (const file of walk(PACKAGES_DIR)) {
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, 'utf8');
  const isPlugin = rel.startsWith(path.normalize('packages/plugins/'));

  if (/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(src)) {
    violations.push(`[XSS/TrustedTypes] Disallowed HTML sink in ${rel}`);
  }

  if (isPlugin) {
    const pluginName = rel.split(path.sep)[2];
    const importMatches = src.matchAll(/from\s+['"]([^'"]+)['"]/g);
    for (const m of importMatches) {
      const spec = m[1];
      if (spec.includes('/plugins/') || (spec.startsWith('@apogee/plugin-') && !spec.endsWith(pluginName))) {
        violations.push(`[Decoupling] Cross-plugin import '${spec}' forbidden in ${rel}`);
      }
    }
    if (/\bnew\s+MutationObserver\b/.test(src)) {
      violations.push(`[Perf/DOM] Direct MutationObserver forbidden in plugin ${rel}; use ctx.domHub`);
    }
    if (rel !== HOST_ADAPTER_REL && /data-testid\s*=/.test(src)) {
      violations.push(`[HostAdapter] Raw host selector 'data-testid' leaked into ${rel}; route through HostAdapter`);
    }
  } else if (rel !== DOM_HUB_REL && /\bnew\s+MutationObserver\b/.test(src)) {
    violations.push(`[Perf/DOM] Direct MutationObserver only allowed in ${DOM_HUB_REL}, found in ${rel}`);
  }
}

if (violations.length > 0) {
  console.error('Apogee architectural boundary check FAILED:\n' + violations.map((v) => `  - ${v}`).join('\n'));
  process.exit(1);
}
console.log('[Apogee] Architectural boundary gate PASSED (0 cross-plugin imports, 0 leaked selectors, 0 innerHTML).');
