import type { GatewayConfig } from './rpc-client';

export interface FontManifestItem {
  readonly name: string;
  readonly url?: string;
  readonly family?: string;
  readonly format?: string;
  readonly sizeBytes?: number;
  readonly etag?: string;
  readonly variable?: boolean;
  readonly weight?: string;
  readonly style?: string;
}

export interface LoadedFontRecord {
  readonly name: string;
  readonly family: string;
  readonly weight: string;
  readonly style: string;
}

export interface LocalFontLoaderOptions {
  readonly doc?: Document;
  readonly fetch?: typeof fetch;
  readonly isMac?: boolean;
}

interface ResolvedFontSpec {
  readonly name: string;
  readonly family: string;
  readonly weight: string;
  readonly style: string;
  readonly isCjkSans: boolean;
}

const ALLOWED_FONT_EXT_RE = /\.(?:woff2|woff|ttf|otf)$/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const CJK_SANS_RE = /noto[\s_-]*sans[\s_-]*(?:cjk[\s_-]*)?(?:sc|hans)/i;
const VF_HINT_RE = /(?:^|[\s_-])(?:vf|variable)(?:$|[\s_.-])|\[[^\]]*wght[^\]]*\]/i;

const KNOWN_FONT_PATTERNS: readonly {
  readonly re: RegExp;
  readonly family: string;
  readonly isCjkSans: boolean;
  readonly defaultVf: boolean;
}[] = [
  { re: CJK_SANS_RE, family: 'Noto Sans SC', isCjkSans: true, defaultVf: true },
  { re: /maple[\s_-]*mono[\s_-]*nf[\s_-]*cn/i, family: 'Maple Mono NF CN', isCjkSans: false, defaultVf: true },
  { re: /maple[\s_-]*mono/i, family: 'Maple Mono', isCjkSans: false, defaultVf: true },
  {
    re: /noto[\s_-]*serif[\s_-]*(?:cjk[\s_-]*)?(?:sc|hans)/i,
    family: 'Noto Serif SC',
    isCjkSans: false,
    defaultVf: true,
  },
  { re: /instrument[\s_-]*serif/i, family: 'Instrument Serif', isCjkSans: false, defaultVf: false },
  { re: /crimson[\s_-]*pro/i, family: 'Crimson Pro', isCjkSans: false, defaultVf: true },
  { re: /google[\s_-]*sans[\s_-]*text/i, family: 'Google Sans Text', isCjkSans: false, defaultVf: true },
  { re: /google[\s_-]*sans/i, family: 'Google Sans', isCjkSans: false, defaultVf: true },
  { re: /jetbrains[\s_-]*mono/i, family: 'JetBrains Mono', isCjkSans: false, defaultVf: true },
  { re: /cascadia[\s_-]*code/i, family: 'Cascadia Code', isCjkSans: false, defaultVf: true },
];

const STATIC_WEIGHT_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/(?:extra|ultra)[\s_-]*light/i, '200'],
  [/(?:extra|ultra)[\s_-]*bold/i, '800'],
  [/(?:semi|demi)[\s_-]*bold/i, '600'],
  [/(?:^|[\s_-])(?:thin|hairline)(?:$|[\s_.-])/i, '100'],
  [/(?:^|[\s_-])light(?:$|[\s_.-])/i, '300'],
  [/(?:^|[\s_-])(?:regular|normal|book)(?:$|[\s_.-])/i, '400'],
  [/(?:^|[\s_-])medium(?:$|[\s_.-])/i, '500'],
  [/(?:^|[\s_-])bold(?:$|[\s_.-])/i, '700'],
  [/(?:^|[\s_-])(?:black|heavy)(?:$|[\s_.-])/i, '900'],
];

/**
 * Platform detection helper aligned with `docs/DESIGN_SYSTEM.md` §5:
 * returns true on macOS so native `PingFang SC` is preserved over bundled `Noto Sans SC`.
 */
export function isMacPlatform(
  nav: { platform?: string; userAgent?: string } | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined
): boolean {
  if (!nav) return false;
  const platform = typeof nav.platform === 'string' ? nav.platform : '';
  const ua = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  if (/mac/i.test(platform)) return true;
  if (/\b(?:macintosh|mac\s?os\s?x|macos)\b/i.test(ua)) return true;
  return false;
}

function sanitizeFontPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (
    trimmed.startsWith('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes(':') ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    return null;
  }
  if (!ALLOWED_FONT_EXT_RE.test(trimmed)) return null;

  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null;
  }
  return segments.join('/');
}

function inferStyle(name: string, explicit?: string): string {
  const cleanExplicit = explicit?.trim();
  if (cleanExplicit) return cleanExplicit;
  if (/oblique/i.test(name)) return 'oblique';
  if (/italic/i.test(name)) return 'italic';
  return 'normal';
}

function inferWeight(
  name: string,
  variableHint: boolean | undefined,
  defaultVf: boolean,
  explicit?: string
): string {
  const cleanExplicit = explicit?.trim();
  if (cleanExplicit) return cleanExplicit;
  if (variableHint === true || VF_HINT_RE.test(name)) return '100 900';
  for (const [re, weight] of STATIC_WEIGHT_PATTERNS) {
    if (re.test(name)) return weight;
  }
  if (variableHint === false) return '400';
  return defaultVf ? '100 900' : '400';
}

function parseManifestItems(payload: unknown): FontManifestItem[] {
  let rawList: unknown[] | null = null;
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.fonts)) rawList = obj.fonts;
    else if (Array.isArray(obj.files)) rawList = obj.files;
    else if (Array.isArray(obj.entries)) rawList = obj.entries;
  }
  if (!rawList) return [];

  const out: FontManifestItem[] = [];
  for (const entry of rawList) {
    if (typeof entry === 'string') {
      out.push({ name: entry });
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const rawName = rec.name ?? rec.file ?? rec.filename ?? rec.path;
      if (typeof rawName !== 'string') continue;
      out.push({
        name: rawName,
        url: typeof rec.url === 'string' ? rec.url : undefined,
        family: typeof rec.family === 'string' ? rec.family : undefined,
        format: typeof rec.format === 'string' ? rec.format : undefined,
        sizeBytes: typeof rec.sizeBytes === 'number' ? rec.sizeBytes : undefined,
        etag: typeof rec.etag === 'string' ? rec.etag : undefined,
        variable: typeof rec.variable === 'boolean' ? rec.variable : undefined,
        weight: typeof rec.weight === 'string' ? rec.weight : undefined,
        style: typeof rec.style === 'string' ? rec.style : undefined,
      });
    }
  }
  return out;
}

function resolveFontSpec(item: FontManifestItem): ResolvedFontSpec | null {
  const cleanName = sanitizeFontPath(item.name);
  if (!cleanName) return null;

  const baseName = cleanName.split('/').pop() ?? cleanName;
  const stem = baseName.replace(ALLOWED_FONT_EXT_RE, '');

  const explicitFamily = item.family?.trim();
  if (explicitFamily) {
    return {
      name: cleanName,
      family: explicitFamily,
      weight: inferWeight(stem, item.variable, false, item.weight),
      style: inferStyle(stem, item.style),
      isCjkSans: CJK_SANS_RE.test(explicitFamily) || CJK_SANS_RE.test(stem),
    };
  }

  for (const known of KNOWN_FONT_PATTERNS) {
    if (known.re.test(stem)) {
      return {
        name: cleanName,
        family: known.family,
        weight: inferWeight(stem, item.variable, known.defaultVf, item.weight),
        style: inferStyle(stem, item.style),
        isCjkSans: known.isCjkSans,
      };
    }
  }

  return null;
}

/**
 * CSP-safe, offline-first local variable font loader.
 *
 * Queries `GET ${origin}/fonts` with `X-Apogee-Token` header (never `?token=` in CSS),
 * streams binary font buffers via `fetch()` -> `ArrayBuffer` -> `new FontFace(...)` ->
 * `document.fonts.add(...)` (bypassing `font-src` CSP), skips bundled `Noto Sans SC` on
 * macOS to preserve native `PingFang SC`, and cleanly removes every registered `FontFace`
 * on `dispose()` for zero-residue teardown.
 */
export class LocalFontLoader {
  private readonly origin: string;
  private readonly token: string;
  private readonly doc: Document;
  private readonly fetchOverride?: typeof fetch;
  private readonly isMacOverride?: boolean;
  private readonly registeredFaces = new Set<FontFace>();
  private readonly loadedFiles = new Set<string>();
  private readonly loadedRecords: LoadedFontRecord[] = [];
  private abortController: AbortController | null = null;
  private inflight: Promise<readonly LoadedFontRecord[]> | null = null;
  private disposed = false;
  private generation = 0;

  constructor(cfg: Pick<GatewayConfig, 'origin' | 'token'>, options?: LocalFontLoaderOptions) {
    this.origin = cfg.origin.replace(/\/+$/, '');
    this.token = cfg.token;
    this.doc = options?.doc ?? document;
    this.fetchOverride = options?.fetch;
    this.isMacOverride = options?.isMac;
  }

  getLoadedFonts(): readonly LoadedFontRecord[] {
    return [...this.loadedRecords];
  }

  async loadAll(): Promise<readonly LoadedFontRecord[]> {
    if (this.disposed) return [];
    if (this.inflight) return this.inflight;

    const fontSet = this.doc.fonts;
    if (typeof FontFace !== 'function' || !fontSet || typeof fontSet.add !== 'function') {
      return [];
    }

    const fetchFn = this.fetchOverride ?? (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return [];

    const gen = this.generation;
    const ac = new AbortController();
    this.abortController = ac;

    const task = this.runLoadAll(fetchFn, fontSet, ac.signal, gen).finally(() => {
      if (this.inflight === task) this.inflight = null;
      if (this.abortController === ac) this.abortController = null;
    });
    this.inflight = task;
    return task;
  }

  private async runLoadAll(
    fetchFn: typeof fetch,
    fontSet: FontFaceSet,
    signal: AbortSignal,
    gen: number
  ): Promise<readonly LoadedFontRecord[]> {
    let payload: unknown;
    try {
      const res = await fetchFn(`${this.origin}/fonts`, {
        headers: { 'X-Apogee-Token': this.token },
        signal,
      });
      if (this.disposed || gen !== this.generation || !res.ok) return [];
      payload = await res.json();
    } catch {
      // Gracefully no-op on 404/network/parse errors (older daemons or empty font dirs).
      return [];
    }

    if (this.disposed || gen !== this.generation) return [];

    const onMac = this.isMacOverride ?? isMacPlatform();
    const specs: ResolvedFontSpec[] = [];
    const seenInBatch = new Set<string>();

    for (const item of parseManifestItems(payload)) {
      const spec = resolveFontSpec(item);
      if (!spec) continue;
      if (onMac && spec.isCjkSans) continue;
      if (this.loadedFiles.has(spec.name) || seenInBatch.has(spec.name)) continue;
      seenInBatch.add(spec.name);
      specs.push(spec);
    }

    if (specs.length === 0) return this.getLoadedFonts();

    await Promise.allSettled(
      specs.map((spec) => this.loadSingleFont(spec, fetchFn, fontSet, signal, gen))
    );

    if (this.disposed || gen !== this.generation) return [];
    return this.getLoadedFonts();
  }

  private async loadSingleFont(
    spec: ResolvedFontSpec,
    fetchFn: typeof fetch,
    fontSet: FontFaceSet,
    signal: AbortSignal,
    gen: number
  ): Promise<LoadedFontRecord | null> {
    try {
      const encodedPath = spec.name
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const res = await fetchFn(`${this.origin}/fonts/${encodedPath}`, {
        headers: { 'X-Apogee-Token': this.token },
        signal,
      });
      if (this.disposed || gen !== this.generation || !res.ok) return null;

      const buffer = await res.arrayBuffer();
      if (this.disposed || gen !== this.generation || buffer.byteLength === 0) return null;

      const face = new FontFace(spec.family, buffer, {
        weight: spec.weight,
        style: spec.style,
        display: 'swap',
      });
      const loadedFace = await face.load();
      if (this.disposed || gen !== this.generation) return null;

      fontSet.add(loadedFace);
      this.registeredFaces.add(loadedFace);
      this.loadedFiles.add(spec.name);
      const record: LoadedFontRecord = {
        name: spec.name,
        family: spec.family,
        weight: spec.weight,
        style: spec.style,
      };
      this.loadedRecords.push(record);
      return record;
    } catch {
      // Never surface console noise for corrupt, missing, or aborted local font files.
      return null;
    }
  }

  dispose(): void {
    if (this.disposed && this.registeredFaces.size === 0) return;
    this.disposed = true;
    this.generation += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.inflight = null;

    const fontSet = this.doc.fonts;
    if (fontSet && typeof fontSet.delete === 'function') {
      for (const face of this.registeredFaces) {
        try {
          fontSet.delete(face);
        } catch {
          // Ignore teardown errors on detached/restricted documents.
        }
      }
    }
    this.registeredFaces.clear();
    this.loadedFiles.clear();
    this.loadedRecords.length = 0;
  }
}
