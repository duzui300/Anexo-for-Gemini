/**
 * Escapes XML delimiter characters in untrusted data before interpolating
 * into XML-tagged prompt blocks so injected closing tags cannot break out.
 */
export function escapeXmlContent(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
