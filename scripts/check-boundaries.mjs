// Static architectural fitness gate for Apogee frontend packages.
// Enforces:
// 1. Zero cross-plugin imports (`packages/plugins/<A>` MUST NOT import `packages/plugins/<B>` via static or dynamic import).
// 2. Host DOM selectors (`data-testid=` / `.agy-`) are strictly confined to `packages/kernel/src/host-adapter.ts`
//    and `packages/kernel/src/host-adapter/*.ts` across all production `.ts`, `.tsx`, and `.css` files under `packages/`.
// 3. Zero runtime unsafe HTML writes (Trusted Types & XSS safety) across production `.ts` / `.tsx`.
// 4. Zero direct `new MutationObserver` outside `packages/kernel/src/dom-hub.ts`.
// 5. `@apogee/kernel` MUST NEVER import `@apogee/soft-glass`, `@apogee/motion`, or `@apogee/ui-kit`
//    so `kernel.js` stays a single self-contained chunk for CSP Blob bootstrap fallback.

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');
const HOST_ADAPTER_REL = path.normalize('packages/kernel/src/host-adapter.ts');
const HOST_ADAPTER_DIR_PREFIX = path.normalize('packages/kernel/src/host-adapter') + path.sep;
const DOM_HUB_REL = path.normalize('packages/kernel/src/dom-hub.ts');

function isHostAdapterFile(rel) {
  if (rel === HOST_ADAPTER_REL) return true;
  if (!rel.startsWith(HOST_ADAPTER_DIR_PREFIX)) return false;
  const sub = rel.slice(HOST_ADAPTER_DIR_PREFIX.length);
  return (
    !sub.includes(path.sep) &&
    !sub.includes('/') &&
    !sub.includes('\\') &&
    !sub.startsWith('.') &&
    sub.endsWith('.ts') &&
    !sub.endsWith('.d.ts')
  );
}

const violations = [];

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === 'generated-types' ||
      entry.name === '__tests__'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const IMPORT_SPEC_RE =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\1/g;

for (const file of walk(PACKAGES_DIR)) {
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, 'utf8');
  const isCss = rel.endsWith('.css');
  const isPlugin = rel.startsWith(path.normalize('packages/plugins/'));

  if (!isHostAdapterFile(rel)) {
    if (/data-testid\s*=/.test(src)) {
      violations.push(
        `[HostAdapter] Raw host selector 'data-testid' leaked into ${rel}; route through HostAdapter`
      );
    }
    if (/(?:^|[^\w-])\.agy-/.test(src)) {
      violations.push(
        `[HostAdapter] Raw host class selector '.agy-' leaked into ${rel}; route through HostAdapter`
      );
    }
  }

  if (isCss) continue;

  if (/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(src)) {
    violations.push(`[XSS/TrustedTypes] Disallowed HTML sink in ${rel}`);
  }

  if (rel !== DOM_HUB_REL && /\bnew\s+MutationObserver\b/.test(src)) {
    violations.push(
      `[Perf/DOM] Direct MutationObserver only allowed in ${DOM_HUB_REL}, found in ${rel}`
    );
  }

  const isKernel = rel.startsWith(path.normalize('packages/kernel/'));
  if (isKernel) {
    for (const m of src.matchAll(IMPORT_SPEC_RE)) {
      const spec = m[2];
      if (
        spec === '@apogee/soft-glass' ||
        spec.startsWith('@apogee/soft-glass/') ||
        spec === '@apogee/motion' ||
        spec.startsWith('@apogee/motion/') ||
        spec === '@apogee/ui-kit' ||
        spec.startsWith('@apogee/ui-kit/') ||
        /[/\\](?:soft-glass|motion|ui-kit)(?:[/\\]|$)/.test(spec)
      ) {
        violations.push(
          `[KernelChunk] '@apogee/kernel' MUST NOT import '${spec}' (${rel}); keep kernel.js single-chunk CSP-safe`
        );
      }
    }
  }

  if (isPlugin) {
    const pluginsRoot = path.join(PACKAGES_DIR, 'plugins');
    const pluginName = rel.split(path.sep)[2];
    for (const m of src.matchAll(IMPORT_SPEC_RE)) {
      const spec = m[2];
      let isCrossPlugin =
        spec.includes('/plugins/') ||
        (spec.startsWith('@apogee/plugin-') && !spec.endsWith(pluginName));

      if (!isCrossPlugin && spec.startsWith('.')) {
        const resolved = path.resolve(path.dirname(file), spec);
        const relFromPlugins = path.relative(pluginsRoot, resolved);
        if (relFromPlugins && !relFromPlugins.startsWith('..') && !path.isAbsolute(relFromPlugins)) {
          const targetPlugin = relFromPlugins.split(path.sep)[0];
          if (targetPlugin && targetPlugin !== pluginName) {
            isCrossPlugin = true;
          }
        }
      }

      if (isCrossPlugin) {
        violations.push(`[Decoupling] Cross-plugin import '${spec}' forbidden in ${rel}`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error(
    'Apogee architectural boundary check FAILED:\n' +
      violations.map((v) => `  - ${v}`).join('\n')
  );
  process.exit(1);
}
console.log(
  '[Apogee] Architectural boundary gate PASSED (0 cross-plugin imports, 0 leaked selectors, 0 disallowed HTML sinks).'
);
