export interface PromptVariable {
  name: string;
  defaultValue: string;
}

// Matches {{name}} and {{name:default value}} without crossing braces.
const VARIABLE_TOKEN_RE = /\{\{\s*([^{}:]+?)(?::([^{}]*))?\s*\}\}/g;

/**
 * Parses `{{variable}}` and `{{variable:default}}` tokens into a deduplicated
 * ordered list by first appearance.
 */
export function parsePromptVariables(template: string): PromptVariable[] {
  const ordered: PromptVariable[] = [];
  const byName = new Map<string, PromptVariable>();

  for (const match of template.matchAll(VARIABLE_TOKEN_RE)) {
    const rawName = match[1]?.trim() ?? '';
    if (!rawName) continue;
    const rawDefault = match[2]?.trim() ?? '';
    const existing = byName.get(rawName);
    if (existing) {
      if (!existing.defaultValue && rawDefault) {
        existing.defaultValue = rawDefault;
      }
      continue;
    }
    const variable: PromptVariable = { name: rawName, defaultValue: rawDefault };
    byName.set(rawName, variable);
    ordered.push(variable);
  }

  return ordered;
}

export function hasPromptVariables(template: string): boolean {
  return parsePromptVariables(template).length > 0;
}

/**
 * Replaces every `{{variable}}` / `{{variable:default}}` occurrence using the
 * supplied values map, falling back to each token's default (or the first
 * declared default for that variable) when a key is omitted.
 */
export function substitutePromptVariables(
  template: string,
  values: Record<string, string>,
): string {
  const defaults = new Map<string, string>();
  for (const variable of parsePromptVariables(template)) {
    defaults.set(variable.name, variable.defaultValue);
  }

  return template.replace(VARIABLE_TOKEN_RE, (fullMatch, rawName: string, rawDefault?: string) => {
    const name = rawName.trim();
    if (!name) return fullMatch;
    if (Object.hasOwn(values, name)) {
      return values[name] ?? '';
    }
    const tokenDefault = rawDefault?.trim() ?? '';
    return tokenDefault || defaults.get(name) || '';
  });
}
