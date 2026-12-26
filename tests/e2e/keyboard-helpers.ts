import { expect, type Locator, type Page } from '@playwright/test';

export type AnexoHostId = 'anexo-sidebar-host' | 'anexo-rail-host' | 'anexo-overlay-host';

const TABBABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'area[href]:not([tabindex="-1"])',
  'button:not(:disabled):not([tabindex="-1"])',
  'input:not(:disabled):not([type="hidden"]):not([tabindex="-1"])',
  'select:not(:disabled):not([tabindex="-1"])',
  'textarea:not(:disabled):not([tabindex="-1"])',
  'iframe:not([tabindex="-1"])',
  '[contenteditable]:not([contenteditable="false"]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Verifies that Chromium's document-level activeElement is the expected
 * extension Shadow DOM host (confirming focus has not leaked to the host page).
 * Works with both open and closed Shadow DOM hosts without touching `el.shadowRoot`.
 */
export async function expectFocusedHost(page: Page, hostId: AnexoHostId): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.activeElement?.id ?? '')).toBe(hostId);
}

/**
 * Asserts that a specific element inside a Shadow DOM host holds deep focus,
 * and optionally confirms `document.activeElement` is the expected shadow host.
 */
export async function expectDeepFocused(locator: Locator, hostId?: AnexoHostId): Promise<void> {
  await expect(locator).toBeFocused();
  if (hostId) {
    await expectFocusedHost(locator.page(), hostId);
  }
}

/**
 * Asserts that some descendant inside `container` currently holds deep focus,
 * and optionally confirms `document.activeElement` is the expected shadow host.
 */
export async function expectFocusInside(container: Locator, hostId?: AnexoHostId): Promise<void> {
  await expect(container.locator(':focus')).toHaveCount(1);
  if (hostId) {
    await expectFocusedHost(container.page(), hostId);
  }
}

/**
 * Returns a Playwright locator matching visible, enabled, tabbable controls
 * inside a dialog or surface container.
 */
export function tabbableLocators(container: Locator): Locator {
  return container.locator(TABBABLE_SELECTOR).filter({ visible: true });
}

/**
 * Asserts roving `tabindex` state across a list of composite widget items
 * (such as `role="tab"` or `role="treeitem"`): exactly `activeIndex` has
 * `tabindex="0"` and every other item has `tabindex="-1"`.
 */
export async function expectRovingTabIndex(items: Locator, activeIndex: number): Promise<void> {
  const count = await items.count();
  expect(count).toBeGreaterThan(activeIndex);
  for (let i = 0; i < count; i += 1) {
    await expect(items.nth(i)).toHaveAttribute('tabindex', i === activeIndex ? '0' : '-1');
  }
}
