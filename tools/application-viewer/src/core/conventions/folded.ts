import type { FoldedValue } from './types.ts';

/** The exact string, when every part of the value is known */
export function exactString(value: FoldedValue | undefined): string | undefined {
  return value?.kind === 'string' ? value.value : undefined;
}

/** The known text at the end of a value, e.g. 'build/x.js' from `plugin_dir_url(__FILE__) . 'build/x.js'` */
export function knownSuffix(value: FoldedValue | undefined): string | undefined {
  if (value?.kind === 'string') return value.value;
  if (value?.kind !== 'concat') return undefined;
  let suffix = '';
  for (const part of [...value.parts].reverse()) {
    if (part.kind !== 'string') break;
    suffix = part.value + suffix;
  }
  return suffix === '' ? undefined : suffix;
}

/** The known text at the start of a value, e.g. 'https://api.example.com/' from a template string */
export function knownPrefix(value: FoldedValue | undefined): string | undefined {
  if (value?.kind === 'string') return value.value;
  if (value?.kind !== 'concat') return undefined;
  let prefix = '';
  for (const part of value.parts) {
    if (part.kind !== 'string') break;
    prefix += part.value;
  }
  return prefix === '' ? undefined : prefix;
}

/** Every string the value is built from, in order, with `placeholder` for each unknown part */
export function withPlaceholders(value: FoldedValue | undefined, placeholder: string): string | undefined {
  if (value === undefined) return undefined;
  if (value.kind === 'string') return value.value;
  if (value.kind === 'concat') return value.parts.map((part) => withPlaceholders(part, placeholder) ?? placeholder).join('');
  return undefined;
}

/** All literal text inside a value, including inside nested calls such as `$wpdb->prepare( "SELECT …" )` */
export function allText(value: FoldedValue | undefined): string {
  if (!value) return '';
  switch (value.kind) {
    case 'string': return value.value;
    case 'expression': return value.text;
    case 'concat': return value.parts.map(allText).join('');
    case 'call': return value.args.map(allText).join(' ');
    default: return '';
  }
}
