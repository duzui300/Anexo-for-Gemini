import { describe, expect, it } from 'vitest';
import { getEnabledMenuItems } from '@/ui/use-menu-keyboard';

describe('getEnabledMenuItems', () => {
  it('returns only connected, enabled, visible [role="menuitem"] elements', () => {
    const container = document.createElement('div');
    container.innerHTML = `
      <button id="first" type="button" role="menuitem">First</button>
      <button id="disabled" type="button" role="menuitem" disabled>Disabled</button>
      <button id="aria-disabled" type="button" role="menuitem" aria-disabled="true">Aria Disabled</button>
      <button id="hidden" type="button" role="menuitem" hidden>Hidden</button>
      <button id="display-none" type="button" role="menuitem" style="display: none">Display None</button>
      <div inert>
        <button id="inert" type="button" role="menuitem">Inert</button>
      </div>
      <button id="non-item" type="button">Not a menuitem</button>
      <button id="last" type="button" role="menuitem">Last</button>
    `;
    document.body.appendChild(container);

    const ids = getEnabledMenuItems(container).map((element) => element.id);
    expect(ids).toEqual(['first', 'last']);
    container.remove();
  });

  it('finds enabled menu items inside an open ShadowRoot', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `
      <button id="shadow-first" type="button" role="menuitem">First</button>
      <button id="shadow-disabled" type="button" role="menuitem" disabled>Disabled</button>
      <button id="shadow-last" type="button" role="menuitem">Last</button>
    `;
    shadow.appendChild(menu);

    const ids = getEnabledMenuItems(menu).map((element) => element.id);
    expect(ids).toEqual(['shadow-first', 'shadow-last']);
    host.remove();
  });
});
