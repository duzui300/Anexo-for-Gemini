import { describe, expect, it } from 'vitest';
import { registerShadowRoot, unregisterShadowRoot } from '@/app/surface-host';
import {
  getDeepActiveElement,
  getFocusableElements,
  isValidReturnTarget,
} from '@/ui/use-dialog-focus';

describe('use-dialog-focus DOM helpers', () => {
  it('traverses nested shadow roots to find the deep active element', () => {
    const outerHost = document.createElement('div');
    document.body.appendChild(outerHost);
    const outerShadow = outerHost.attachShadow({ mode: 'open' });

    const innerHost = document.createElement('div');
    outerShadow.appendChild(innerHost);
    const innerShadow = innerHost.attachShadow({ mode: 'open' });

    const button = document.createElement('button');
    button.textContent = 'Deep button';
    innerShadow.appendChild(button);

    button.focus();
    expect(getDeepActiveElement()).toBe(button);
  });

  it('traverses registered closed shadow roots to find the deep active element', () => {
    const outerHost = document.createElement('div');
    document.body.appendChild(outerHost);
    const outerShadow = outerHost.attachShadow({ mode: 'closed' });
    registerShadowRoot(outerHost, outerShadow);

    const innerHost = document.createElement('div');
    outerShadow.appendChild(innerHost);
    const innerShadow = innerHost.attachShadow({ mode: 'closed' });
    registerShadowRoot(innerHost, innerShadow);

    const button = document.createElement('button');
    button.textContent = 'Closed deep button';
    innerShadow.appendChild(button);

    expect(outerHost.shadowRoot).toBeNull();
    expect(innerHost.shadowRoot).toBeNull();

    button.focus();
    expect(getDeepActiveElement()).toBe(button);

    unregisterShadowRoot(innerHost);
    unregisterShadowRoot(outerHost);
    outerHost.remove();
  });

  it('filters out tabindex=-1, disabled, hidden, and inert elements from focusable queries', () => {
    const container = document.createElement('div');
    container.innerHTML = `
      <button id="visible-btn" type="button">Visible</button>
      <button id="disabled-btn" type="button" disabled>Disabled</button>
      <fieldset disabled>
        <button id="fieldset-disabled" type="button">Fieldset Disabled</button>
      </fieldset>
      <input id="file-input" type="file" tabindex="-1" class="ax-visually-hidden" />
      <button id="option-btn" type="button" role="option" tabindex="-1">Option</button>
      <input id="type-hidden" type="hidden" />
      <button id="attr-hidden" type="button" hidden>Hidden</button>
      <div hidden>
        <button id="ancestor-hidden" type="button">Ancestor Hidden</button>
      </div>
      <button id="display-none" type="button" style="display: none">Display None</button>
      <div style="display: none">
        <button id="ancestor-display-none" type="button">Ancestor Display None</button>
      </div>
      <button id="visibility-hidden" type="button" style="visibility: hidden">Visibility Hidden</button>
      <div inert>
        <button id="ancestor-inert" type="button">Ancestor Inert</button>
      </div>
      <a id="valid-link" href="#top">Link</a>
      <input id="text-input" type="text" />
    `;
    document.body.appendChild(container);

    const ids = getFocusableElements(container).map((element) => element.id);
    expect(ids).toEqual(['visible-btn', 'valid-link', 'text-input']);
  });

  it('detects inert shadow host ancestors and validates return targets', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const button = document.createElement('button');
    button.textContent = 'Shadow button';
    shadow.appendChild(button);

    expect(isValidReturnTarget(button)).toBe(true);

    host.setAttribute('inert', '');
    expect(isValidReturnTarget(button)).toBe(false);

    host.removeAttribute('inert');
    expect(isValidReturnTarget(button)).toBe(true);

    button.disabled = true;
    expect(isValidReturnTarget(button)).toBe(false);

    button.disabled = false;
    host.remove();
    expect(isValidReturnTarget(button)).toBe(false);
  });
});
