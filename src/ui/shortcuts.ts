export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const uaPlatform = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData?.platform;
  return /mac|iphone|ipad/i.test(uaPlatform || navigator.platform || '');
}

export function formatShortcut(mac: string, other: string): string {
  return isMacPlatform() ? mac : other;
}
