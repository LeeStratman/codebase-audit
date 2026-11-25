<?php
/**
 * For each PHP file named on the command line, say whether requesting it runs code.
 *
 * Used by the webroot step (lib/webroot.py). Reads the file's tokens, never runs it.
 * A file "runs on load" when a statement at the top level does something other than
 * declare: classes, functions, interfaces, traits, enums, namespace, use, declare,
 * const, define(), require/include and `if (!class_exists(...))`-style wrappers count
 * as declaring. Output and any other statement count as running.
 *
 * A guard is a top-level statement that stops a direct request before anything runs:
 *   sapi:      php_sapi_name() / PHP_SAPI checked (a command-line-only script)
 *   wordpress: defined('ABSPATH') or 'WPINC' checked (WordPress's direct-access guard)
 *   constant:  another defined('X') check that exits (an app's own bootstrap guard)
 * It only counts when it comes before the first statement that runs.
 *
 * Prints one JSON object: {"files": {path: {...}}, "errors": {path: message}}.
 */

declare(strict_types=1);

const DECLARES = [T_FUNCTION, T_CLASS, T_INTERFACE, T_TRAIT, T_ABSTRACT, T_FINAL, T_NAMESPACE, T_USE,
    T_DECLARE, T_CONST, T_REQUIRE, T_REQUIRE_ONCE, T_INCLUDE, T_INCLUDE_ONCE, T_ATTRIBUTE];
// Process setup a direct request can run without doing anything visible.
const SETUP_CALLS = ['error_reporting', 'ini_set', 'date_default_timezone_set', 'setlocale', 'mb_internal_encoding',
    'spl_autoload_register', 'set_error_handler', 'set_exception_handler', 'assert_options'];
const SKIP = [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT, T_OPEN_TAG, T_CLOSE_TAG];

function significant(array $tokens): array
{
    $out = [];
    foreach ($tokens as $t) {
        if (is_array($t) && in_array($t[0], SKIP, true)) {
            continue;
        }
        if (is_array($t) && $t[0] === T_INLINE_HTML && trim($t[1]) === '') {
            continue;
        }
        $out[] = $t;
    }
    return $out;
}

/** Split the top level into statements: [first token index, last token index]. */
function statements(array $toks): array
{
    $out = [];
    $n = count($toks);
    $i = 0;
    while ($i < $n) {
        $start = $i;
        $depth = 0;
        $paren = 0;
        for (; $i < $n; $i++) {
            $t = $toks[$i];
            $s = is_array($t) ? $t[1] : $t;
            if ($s === '(' || $s === '[') {
                $paren++;
            } elseif ($s === ')' || $s === ']') {
                $paren--;
            } elseif ($s === '{' || (is_array($t) && in_array($t[0], [T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES], true))) {
                $depth++;
            } elseif ($s === '}') {
                $depth--;
                // A block ends the statement unless an else/elseif/catch/finally or `;` follows.
                if ($depth === 0 && $paren === 0) {
                    $next = $toks[$i + 1] ?? null;
                    $nk = is_array($next) ? $next[0] : $next;
                    if (!in_array($nk, [T_ELSE, T_ELSEIF, T_CATCH, T_FINALLY, ';', ')', ','], true)
                        && !(is_array($next) && $next[0] === T_WHILE)) {
                        $i++;
                        break;
                    }
                }
            } elseif ($s === ';' && $depth === 0 && $paren === 0) {
                $i++;
                break;
            } elseif (is_array($t) && $t[0] === T_INLINE_HTML && $depth === 0) {
                if ($i === $start) {
                    $i++;
                }
                break;
            }
        }
        $out[] = [$start, $i - 1];
    }
    return $out;
}

function text(array $toks, int $a, int $b): string
{
    $s = '';
    for ($k = $a; $k <= $b; $k++) {
        $s .= (is_array($toks[$k]) ? $toks[$k][1] : $toks[$k]) . ' ';
    }
    return $s;
}

function line(array $toks, int $a): int
{
    for ($k = $a; $k < count($toks); $k++) {
        if (is_array($toks[$k])) {
            return $toks[$k][2];
        }
    }
    return 0;
}

function stops(string $s): bool
{
    return (bool) preg_match('/\b(exit|die|return)\b|header\s*\(|http_response_code|throw\b/i', $s);
}

/** sapi / wordpress / constant when the statement is a guard, otherwise null. */
function guard(string $s): ?string
{
    if (!stops($s)) {
        return null;
    }
    if (preg_match('/php_sapi_name|PHP_SAPI/i', $s)) {
        return 'sapi';
    }
    if (preg_match('/defined\s*\(\s*[\'"](ABSPATH|WPINC|WP_UNINSTALL_PLUGIN|WP_CLI)[\'"]/', $s)) {
        return 'wordpress';
    }
    if (preg_match('/defined\s*\(/', $s)) {
        return 'constant';
    }
    return null;
}

function declares(array $toks, int $a, int $b): bool
{
    $first = $toks[$a];
    $kind = is_array($first) ? $first[0] : $first;
    if (in_array($kind, DECLARES, true)) {
        // `use` inside a closure never reaches the top level; `function (` at the top level would be a call.
        return !($kind === T_FUNCTION && ($toks[$a + 1] ?? null) === '(');
    }
    if (defined('T_ENUM') && $kind === T_ENUM) {
        return true;
    }
    if (defined('T_READONLY') && $kind === T_READONLY) {
        return true;
    }
    if ($kind === T_STRING && (strtolower($first[1]) === 'define' || in_array(strtolower($first[1]), SETUP_CALLS, true))
        && ($toks[$a + 1] ?? null) === '(') {
        return true;
    }
    // return function (...) {...}; / return [...]; : a config or route file handing a value to its includer.
    if ($kind === T_RETURN) {
        $next = $toks[$a + 1] ?? null;
        $nk = is_array($next) ? $next[0] : $next;
        return in_array($nk, [T_FUNCTION, T_FN, T_STATIC, T_ARRAY, '[', T_CONSTANT_ENCAPSED_STRING, T_LNUMBER, T_DNUMBER, ';'], true)
            || ($nk === T_STRING && in_array(strtolower($next[1]), ['true', 'false', 'null'], true));
    }
    if ($kind === ';') {
        return true;
    }
    // if (!class_exists('X')) { class X ... }: a conditional declaration.
    if ($kind === T_IF) {
        return (bool) preg_match('/^\s*if\s*\(\s*!?\s*\\\\?(class_exists|function_exists|interface_exists|trait_exists|enum_exists|defined)\s*\(/i',
            text($toks, $a, min($b, $a + 12)));
    }
    return false;
}

function scan(string $path): array
{
    $code = file_get_contents($path);
    $toks = significant(token_get_all($code));
    $guard = null;
    $guardLine = null;
    $runs = null;
    foreach (statements($toks) as [$a, $b]) {
        if ($a > $b) {
            continue;
        }
        $s = text($toks, $a, $b);
        $g = guard($s);
        if ($g !== null && $runs === null) {
            $guard ??= $g;
            $guardLine ??= line($toks, $a);
            continue;
        }
        if ($runs === null && !declares($toks, $a, $b)) {
            $t = $toks[$a];
            $output = (is_array($t) && in_array($t[0], [T_INLINE_HTML, T_ECHO, T_OPEN_TAG_WITH_ECHO, T_PRINT], true));
            $runs = [
                'line' => line($toks, $a),
                'what' => is_array($t) && $t[0] === T_INLINE_HTML ? 'HTML output' : trim(substr(preg_replace('/\s+/', ' ', $s), 0, 80)),
                'output' => $output,
            ];
        }
    }
    return [
        'runs_on_load' => $runs !== null,
        'first_line' => $runs['line'] ?? null,
        'first_statement' => $runs['what'] ?? null,
        // Starts by printing markup: a template partial, not a script.
        'template' => $runs['output'] ?? false,
        'guard' => $guard,
        'guard_line' => $guardLine,
        'uses_argv' => (bool) preg_match('/\$(argv|argc)\b|\$_SERVER\s*\[\s*[\'"]argv/', $code),
        'reads_request' => (bool) preg_match('/\$_(GET|POST|REQUEST|COOKIE|FILES)\b|php:\/\/input/', $code),
    ];
}

$files = [];
$errors = [];
foreach (array_slice($argv, 1) as $path) {
    try {
        $files[$path] = scan($path);
    } catch (Throwable $e) {
        $errors[$path] = $e->getMessage();
    }
}
echo json_encode(['files' => $files, 'errors' => $errors], JSON_UNESCAPED_SLASHES);
