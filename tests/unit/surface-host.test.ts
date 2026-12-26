import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Surface, SurfaceName } from '@/app/surface-host';
import baseCss from '@/ui/base.css?inline';
import surfaceCss from '@/ui/surface.css?inline';
import tokensCss from '@/ui/tokens.css?inline';
import { Z_INDEX } from '@/ui/z-index';

const EXPECTED_SHARED_CSS = `${tokensCss}\n${baseCss}\n${surfaceCss}`;
const createdSurfaces: Surface[] = [];

function trackSurface(surface: Surface): Surface {
  createdSurfaces.push(surface);
  return surface;
}

afterEach(() => {
  while (createdSurfaces.length > 0) {
    const surface = createdSurfaces.pop();
    act(() => {
      surface?.destroy();
    });
  }
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('surface-host', () => {
  describe('createSurface structure and placement', () => {
    it.each<SurfaceName>(['rail', 'overlay', 'sidebar'])(
      'creates host, closed ShadowRoot, registry entry, and .ax-root container for %s by default',
      async (name) => {
        vi.resetModules();
        const { createSurface, getSurfaceShadowRoot } = await import('@/app/surface-host');

        const surface = trackSurface(createSurface(name));

        expect(surface.name).toBe(name);
        expect(surface.host).toBeInstanceOf(HTMLDivElement);
        expect(surface.host.id).toBe(`anexo-${name}-host`);
        expect(surface.host.dataset.anexoSurface).toBe(name);
        expect(surface.host.getAttribute('data-anexo-surface')).toBe(name);
        expect(surface.host.shadowRoot).toBeNull();
        expect(surface.shadow.mode).toBe('closed');
        expect(getSurfaceShadowRoot(surface.host)).toBe(surface.shadow);
        expect(surface.root).toBeInstanceOf(HTMLDivElement);
        expect(surface.root.className).toBe('ax-root');
        expect(surface.root.dataset.axTheme).toBe('light');
        expect(surface.shadow.contains(surface.root)).toBe(true);
      },
    );

    it('attaches an open ShadowRoot when __ANEXO_OPEN_SHADOW__ is enabled for E2E', async () => {
      vi.stubGlobal('__ANEXO_OPEN_SHADOW__', true);
      vi.resetModules();
      const { createSurface, getSurfaceShadowRoot } = await import('@/app/surface-host');

      const surface = trackSurface(createSurface('sidebar'));

      expect(surface.shadow.mode).toBe('open');
      expect(surface.host.shadowRoot).toBe(surface.shadow);
      expect(getSurfaceShadowRoot(surface.host)).toBe(surface.shadow);
    });

    it('applies rail host placement styles against Z_INDEX.rail', async () => {
      vi.resetModules();
      const { createSurface } = await import('@/app/surface-host');

      const { host } = trackSurface(createSurface('rail'));

      expect(host.style.position).toBe('fixed');
      expect(host.style.top).toBe('auto');
      expect(host.style.right).toBe('12px');
      expect(host.style.bottom).toBe('16px');
      expect(host.style.width).toBe('44px');
      expect(host.style.maxWidth).toBe('calc(100vw - 24px)');
      expect(host.style.maxHeight).toBe('72vh');
      expect(host.style.zIndex).toBe(String(Z_INDEX.rail));
      expect(host.style.pointerEvents).toBe('none');
      expect(host.style.transition).toBe('width 320ms cubic-bezier(0.22, 0.7, 0.25, 1)');
    });

    it('applies overlay host placement styles against Z_INDEX.overlay', async () => {
      vi.resetModules();
      const { createSurface } = await import('@/app/surface-host');

      const { host } = trackSurface(createSurface('overlay'));

      expect(host.style.position).toBe('fixed');
      expect(host.style.inset).toBe('0px');
      expect(host.style.zIndex).toBe(String(Z_INDEX.overlay));
      expect(host.style.pointerEvents).toBe('none');
    });

    it('applies sidebar host placement styles against Z_INDEX.sidebar', async () => {
      vi.resetModules();
      const { createSurface } = await import('@/app/surface-host');

      const { host } = trackSurface(createSurface('sidebar'));

      expect(host.style.position).toBe('fixed');
      expect(host.style.inset).toBe('0px');
      expect(host.style.zIndex).toBe(String(Z_INDEX.sidebar));
      expect(host.style.pointerEvents).toBe('none');
    });
  });

  describe('sharedSheet caching and fallback', () => {
    it('constructs and caches one CSSStyleSheet and adopts it across surfaces', async () => {
      const replaceSyncSpy = vi.fn();
      let constructCount = 0;

      class MockCSSStyleSheet {
        cssText = '';
        constructor() {
          constructCount += 1;
        }
        replaceSync(css: string): void {
          this.cssText = css;
          replaceSyncSpy(css);
        }
      }

      vi.stubGlobal('CSSStyleSheet', MockCSSStyleSheet);
      vi.resetModules();
      const { createSurface } = await import('@/app/surface-host');

      const sidebar = trackSurface(createSurface('sidebar'));
      const rail = trackSurface(createSurface('rail'));

      expect(constructCount).toBe(1);
      expect(replaceSyncSpy).toHaveBeenCalledTimes(1);
      expect(replaceSyncSpy).toHaveBeenCalledWith(EXPECTED_SHARED_CSS);

      expect(sidebar.shadow.adoptedStyleSheets).toHaveLength(1);
      expect(rail.shadow.adoptedStyleSheets).toHaveLength(1);
      expect(sidebar.shadow.adoptedStyleSheets[0]).toBeInstanceOf(MockCSSStyleSheet);
      expect(rail.shadow.adoptedStyleSheets[0]).toBe(sidebar.shadow.adoptedStyleSheets[0]);
      expect(sidebar.shadow.querySelector('style')).toBeNull();
      expect(rail.shadow.querySelector('style')).toBeNull();
    });

    it('falls back to a <style> element when CSSStyleSheet is undefined', async () => {
      vi.stubGlobal('CSSStyleSheet', undefined);
      vi.resetModules();
      const { createSurface } = await import('@/app/surface-host');

      const sidebar = trackSurface(createSurface('sidebar'));
      const overlay = trackSurface(createSurface('overlay'));

      const sidebarStyle = sidebar.shadow.querySelector('style');
      const overlayStyle = overlay.shadow.querySelector('style');
      expect(sidebarStyle).not.toBeNull();
      expect(overlayStyle).not.toBeNull();
      expect(sidebarStyle?.textContent).toBe(EXPECTED_SHARED_CSS);
      expect(overlayStyle?.textContent).toBe(EXPECTED_SHARED_CSS);
    });

    it('falls back to a <style> element when CSSStyleSheet.prototype.replaceSync is missing', async () => {
      class LegacyStyleSheet {}

      vi.stubGlobal('CSSStyleSheet', LegacyStyleSheet);
      vi.resetModules();
      const { createSurface } = await import('@/app/surface-host');

      const surface = trackSurface(createSurface('rail'));
      const style = surface.shadow.querySelector('style');
      expect(style).not.toBeNull();
      expect(style?.textContent).toBe(EXPECTED_SHARED_CSS);
    });

    it('falls back to a <style> element when CSSStyleSheet.prototype.replaceSync throws', async () => {
      const replaceSyncSpy = vi.fn((_css: string) => {
        throw new Error('replaceSync unsupported');
      });

      class ThrowingStyleSheet {
        replaceSync(css: string): void {
          replaceSyncSpy(css);
        }
      }

      vi.stubGlobal('CSSStyleSheet', ThrowingStyleSheet);
      vi.resetModules();
      const { createSurface } = await import('@/app/surface-host');

      const first = trackSurface(createSurface('sidebar'));
      const second = trackSurface(createSurface('overlay'));

      expect(replaceSyncSpy).toHaveBeenCalledTimes(1);
      expect(replaceSyncSpy).toHaveBeenCalledWith(EXPECTED_SHARED_CSS);
      expect(first.shadow.querySelector('style')?.textContent).toBe(EXPECTED_SHARED_CSS);
      expect(second.shadow.querySelector('style')?.textContent).toBe(EXPECTED_SHARED_CSS);
    });
  });

  describe('applyTheme and destroy', () => {
    it('updates dataset.axTheme on both host and root for all surfaces', async () => {
      vi.resetModules();
      const { applyTheme, createSurface } = await import('@/app/surface-host');

      const surfaces = [
        trackSurface(createSurface('sidebar')),
        trackSurface(createSurface('rail')),
        trackSurface(createSurface('overlay')),
      ];

      applyTheme(surfaces, 'dark');
      for (const surface of surfaces) {
        expect(surface.host.dataset.axTheme).toBe('dark');
        expect(surface.root.dataset.axTheme).toBe('dark');
      }

      applyTheme(surfaces, 'light');
      for (const surface of surfaces) {
        expect(surface.host.dataset.axTheme).toBe('light');
        expect(surface.root.dataset.axTheme).toBe('light');
      }
    });

    it('unmounts reactRoot, unregisters shadow root, and removes host element on destroy()', async () => {
      vi.resetModules();
      const { createSurface, getSurfaceShadowRoot } = await import('@/app/surface-host');

      const surface = createSurface('overlay');
      document.body.append(surface.host);
      expect(document.body.contains(surface.host)).toBe(true);
      expect(getSurfaceShadowRoot(surface.host)).toBe(surface.shadow);

      const unmountSpy = vi.spyOn(surface.reactRoot, 'unmount');
      act(() => {
        surface.destroy();
      });

      expect(unmountSpy).toHaveBeenCalledTimes(1);
      expect(getSurfaceShadowRoot(surface.host)).toBeNull();
      expect(document.body.contains(surface.host)).toBe(false);
      expect(surface.host.isConnected).toBe(false);
    });
  });
});
