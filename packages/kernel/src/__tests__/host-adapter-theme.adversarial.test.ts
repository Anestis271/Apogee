import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostAdapter } from '../host-adapter';

describe('Adversarial: HostAdapter Theme Token Reader & /theme Wallpaper Target Collector', () => {
  let adapter: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
    document.body.removeAttribute('data-agy-home-glow');
    adapter = new HostAdapter(document);
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
    document.body.removeAttribute('data-agy-home-glow');
  });

  describe('1. readHostThemeTokens()', () => {
    it('returns all null fields safely when no inline theme variables are set on html.style', () => {
      const snap = adapter.readHostThemeTokens();
      expect(snap).toEqual({
        background: null,
        foreground: null,
        primary: null,
        primaryForeground: null,
        link: null,
        success: null,
        warning: null,
        error: null,
        codeForeground: null,
      });
    });

    it('reads all 9 inline html.style custom properties, trims surrounding whitespace, and ignores unset or whitespace-only vars', () => {
      const st = document.documentElement.style;
      st.setProperty('--background', '  #101218  ');
      st.setProperty('--foreground', '\t#f0f2f5\n');
      st.setProperty('--primary', ' #ff5588 ');
      st.setProperty('--primary-foreground', '#090a0d');
      st.setProperty('--link', 'rgb(80, 180, 255)');
      st.setProperty('--success', '   ');
      st.setProperty('--warning', '#eab308');
      st.setProperty('--error', '');
      st.setProperty('--code-foreground', '  #d2e0ff');

      // Apogee's own variables and body inline variables MUST NOT bleed into host tokens
      st.setProperty('--apogee-accent', '#123456');
      document.body.style.setProperty('--success', '#00ff00');
      document.body.style.setProperty('--error', '#ff0000');

      const snap = adapter.readHostThemeTokens();
      expect(snap).toEqual({
        background: '#101218',
        foreground: '#f0f2f5',
        primary: '#ff5588',
        primaryForeground: '#090a0d',
        link: 'rgb(80, 180, 255)',
        success: null,
        warning: '#eab308',
        error: null,
        codeForeground: '#d2e0ff',
      });
    });

    it('reflects live mutations and removals on html.style immediately without stale caching', () => {
      const st = document.documentElement.style;
      st.setProperty('--primary', '#ff0000');
      expect(adapter.readHostThemeTokens().primary).toBe('#ff0000');

      st.setProperty('--primary', '#00cc88');
      st.setProperty('--success', '#22c55e');
      const updated = adapter.readHostThemeTokens();
      expect(updated.primary).toBe('#00cc88');
      expect(updated.success).toBe('#22c55e');

      st.removeProperty('--primary');
      expect(adapter.readHostThemeTokens().primary).toBeNull();
    });
  });

  describe('2. collectPluginThemeWallpaperTargets()', () => {
    it('collects home/chat /theme wallpapers, frosted greeting pills, and home-glow sheets containing .agy-home', () => {
      document.body.setAttribute('data-agy-home-glow', '');

      const homeWp = document.createElement('div');
      homeWp.setAttribute('data-plugin-theme-wallpaper', 'home');

      const chatWp = document.createElement('div');
      chatWp.setAttribute('data-plugin-theme-wallpaper', 'chat');

      const unrelatedWp = document.createElement('div');
      unrelatedWp.setAttribute('data-plugin-theme-wallpaper', 'sidebar');

      const frostedPill = document.createElement('h1');
      frostedPill.className = 'home-greeting-title home-greeting-frosted';

      const plainGreetingTitle = document.createElement('h1');
      plainGreetingTitle.className = 'home-greeting-title';

      const plainFrosted = document.createElement('div');
      plainFrosted.className = 'home-greeting-frosted';

      const homeSheet = document.createElement('div');
      homeSheet.className = 'agy-sheet';
      const agyHome = document.createElement('div');
      agyHome.className = 'agy-home';
      homeSheet.append(homeWp, frostedPill, plainGreetingTitle, plainFrosted, agyHome);

      const chatSheet = document.createElement('div');
      chatSheet.className = 'agy-sheet';
      chatSheet.append(chatWp, unrelatedWp);

      document.body.append(homeSheet, chatSheet);

      const targets = adapter.collectPluginThemeWallpaperTargets();
      expect(targets.wallpapers).toEqual([homeWp, chatWp]);
      expect(targets.homeFrostedPills).toEqual([frostedPill]);
      expect(targets.homeGlowSheets).toEqual([homeSheet]);
      expect(targets.homeGlowSheets).not.toContain(chatSheet);
    });

    it('does NOT match .agy-sheet containing .agy-home when body[data-agy-home-glow] is absent', () => {
      document.body.removeAttribute('data-agy-home-glow');

      const homeSheet = document.createElement('div');
      homeSheet.className = 'agy-sheet';
      const agyHome = document.createElement('div');
      agyHome.className = 'agy-home';
      homeSheet.appendChild(agyHome);
      document.body.appendChild(homeSheet);

      const targets = adapter.collectPluginThemeWallpaperTargets();
      expect(targets.homeGlowSheets).toEqual([]);

      // Adding body[data-agy-home-glow] enables detection
      document.body.setAttribute('data-agy-home-glow', '1');
      expect(adapter.collectPluginThemeWallpaperTargets().homeGlowSheets).toEqual([homeSheet]);
    });

    it('STRICTLY excludes any matching node that is itself or nested inside [data-apogee-owned="1"]', () => {
      document.body.setAttribute('data-agy-home-glow', '1');

      // Legitimate host nodes
      const hostHomeWp = document.createElement('div');
      hostHomeWp.setAttribute('data-plugin-theme-wallpaper', 'home');
      const hostFrosted = document.createElement('div');
      hostFrosted.className = 'home-greeting-title home-greeting-frosted';
      const hostSheet = document.createElement('div');
      hostSheet.className = 'agy-sheet';
      const hostHome = document.createElement('div');
      hostHome.className = 'agy-home';
      hostSheet.append(hostHomeWp, hostFrosted, hostHome);

      // Owned ancestor containing decoys of every target category
      const ownedRoot = document.createElement('div');
      ownedRoot.setAttribute('data-apogee-owned', '1');

      const ownedHomeWp = document.createElement('div');
      ownedHomeWp.setAttribute('data-plugin-theme-wallpaper', 'home');
      const ownedChatWp = document.createElement('div');
      ownedChatWp.setAttribute('data-plugin-theme-wallpaper', 'chat');
      const ownedFrosted = document.createElement('div');
      ownedFrosted.className = 'home-greeting-title home-greeting-frosted';
      const ownedSheet = document.createElement('div');
      ownedSheet.className = 'agy-sheet';
      const ownedHome = document.createElement('div');
      ownedHome.className = 'agy-home';
      ownedSheet.append(ownedHomeWp, ownedChatWp, ownedFrosted, ownedHome);
      ownedRoot.appendChild(ownedSheet);

      // Self-owned nodes outside ownedRoot
      const selfOwnedWp = document.createElement('div');
      selfOwnedWp.setAttribute('data-apogee-owned', '1');
      selfOwnedWp.setAttribute('data-plugin-theme-wallpaper', 'chat');

      const selfOwnedFrosted = document.createElement('div');
      selfOwnedFrosted.setAttribute('data-apogee-owned', '1');
      selfOwnedFrosted.className = 'home-greeting-title home-greeting-frosted';

      const selfOwnedSheet = document.createElement('div');
      selfOwnedSheet.setAttribute('data-apogee-owned', '1');
      selfOwnedSheet.className = 'agy-sheet';
      const selfOwnedHome = document.createElement('div');
      selfOwnedHome.className = 'agy-home';
      selfOwnedSheet.appendChild(selfOwnedHome);

      document.body.append(hostSheet, ownedRoot, selfOwnedWp, selfOwnedFrosted, selfOwnedSheet);

      const targets = adapter.collectPluginThemeWallpaperTargets();
      expect(targets.wallpapers).toEqual([hostHomeWp]);
      expect(targets.homeFrostedPills).toEqual([hostFrosted]);
      expect(targets.homeGlowSheets).toEqual([hostSheet]);
    });
  });
});
