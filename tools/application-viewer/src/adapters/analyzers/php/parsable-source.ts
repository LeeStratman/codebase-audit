/**
 * tree-sitter-php (0.24.2, the latest release) rejects two things PHP allows, and either one turns the rest of the
 * file into a syntax error:
 *  - a constant declared with the name `NAMESPACE` (other reserved words, and reading `Class::NAMESPACE`, parse fine);
 *  - a trailing comma in a grouped `use A\{ B, C, };`.
 * Before parsing, both are rewritten on the same line, so every location stays right. The declared name becomes a
 * stand-in that `declaredConstantName` swaps back wherever a declaration's name is read.
 */
const STAND_IN_PREFIX = '__APPLICATION_VIEWER_RESERVED_';
const RESERVED_DECLARATION = /(\bconst\s+(?:\??[\w\\|]+\s+)?)(namespace)(?=\s*=)/gi;
const GROUP_USE_TRAILING_COMMA = /(\buse\s+(?:function\s+|const\s+)?\\?[\w\\]+\\\{[^{}]*?),(\s*\})/gi;

export function parsableSource(content: string): string {
  return content
    .replace(RESERVED_DECLARATION, (_match, prefix: string, name: string) => `${prefix}${STAND_IN_PREFIX}${name}`)
    .replace(GROUP_USE_TRAILING_COMMA, '$1 $2');
}

export function declaredConstantName(parsedName: string): string {
  return parsedName.startsWith(STAND_IN_PREFIX) ? parsedName.slice(STAND_IN_PREFIX.length) : parsedName;
}
