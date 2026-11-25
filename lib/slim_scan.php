<?php
/**
 * Read a Slim 4 app's structure from PHP tokens, never running it.
 *
 * Used by the slim step (lib/slim.py). Arguments: the source root, then the PHP
 * files to scan. For each file it finds:
 *   - route definitions: $x->get/post/put/patch/delete/options/any/map/group(...)
 *     whose pattern is a string literal ('', '/…' or '[…'), with the middleware
 *     chained onto each one (->add(...)) and the groups around it;
 *   - app-level calls: $app->add(...), addMiddleware, addErrorMiddleware,
 *     addRoutingMiddleware, addBodyParsingMiddleware at the start of a statement;
 *   - require/include targets it can resolve (__DIR__ . '…', dirname(__DIR__[, n]) . '…', '…');
 *   - JSON written to a response body ($b->write(json_encode(...))) and whether
 *     the function around it mentions Content-Type.
 * A bootstrap is a file that creates the app (AppFactory::create…, Bridge::create,
 * new App). For each, the scanner follows its requires in order and lists the
 * app-level middleware and routes it reaches, so middleware order can be checked
 * across files. Names in the bootstrap's own code that look like a login check
 * (SAML, auth, login, SSO, JWT) before the app runs are reported as a "gate".
 *
 * Prints one JSON object: {"apps": [...], "routes": [...], "json_writes": [...], "errors": {...}}.
 */

declare(strict_types=1);

const SKIP = [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT, T_OPEN_TAG, T_CLOSE_TAG, T_INLINE_HTML];
const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'any', 'map', 'group'];
const APP_CALLS = ['add', 'addmiddleware', 'adderrormiddleware', 'addroutingmiddleware', 'addbodyparsingmiddleware'];
const NAME_TOKENS = [T_STRING, T_NAME_QUALIFIED, T_NAME_FULLY_QUALIFIED, T_NAME_RELATIVE];
const GATE_RE = '/saml|auth(?!or)|login|(^|_)sso|jwt|oauth/i';

function sig(array $tokens): array
{
    $out = [];
    $line = 1;
    foreach ($tokens as $t) {
        if (is_array($t)) {
            $line = $t[2];
            if (in_array($t[0], SKIP, true)) {
                continue;
            }
            $out[] = ['id' => $t[0], 'text' => $t[1], 'line' => $t[2]];
        } else {
            $out[] = ['id' => $t, 'text' => $t, 'line' => $line];
        }
    }
    return $out;
}

function is(array $t, $id, ?string $text = null): bool
{
    return $t['id'] === $id && ($text === null || strcasecmp($t['text'], $text) === 0);
}

/** Index of the bracket closing the one opened at $i, or count($s) - 1. */
function closing(array $s, int $i): int
{
    $depth = 0;
    $n = count($s);
    for ($j = $i; $j < $n; $j++) {
        $id = $s[$j]['id'];
        if ($id === '(' || $id === '[' || $id === '{' || $id === T_CURLY_OPEN || $id === T_DOLLAR_OPEN_CURLY_BRACES) {
            $depth++;
        } elseif ($id === ')' || $id === ']' || $id === '}') {
            $depth--;
            if ($depth === 0) {
                return $j;
            }
        }
    }
    return $n - 1;
}

/** Top-level arguments between ( at $open and ) at $close, as [start, end] index pairs. */
function args(array $s, int $open, int $close): array
{
    $out = [];
    $start = $open + 1;
    $depth = 0;
    for ($j = $open + 1; $j < $close; $j++) {
        $id = $s[$j]['id'];
        if ($id === '(' || $id === '[' || $id === '{' || $id === T_CURLY_OPEN) {
            $depth++;
        } elseif ($id === ')' || $id === ']' || $id === '}') {
            $depth--;
        } elseif ($id === ',' && $depth === 0) {
            $out[] = [$start, $j - 1];
            $start = $j + 1;
        }
    }
    if ($start <= $close - 1) {
        $out[] = [$start, $close - 1];
    }
    return $out;
}

function literal(array $t): ?string
{
    if ($t['id'] !== T_CONSTANT_ENCAPSED_STRING) {
        return null;
    }
    return stripcslashes(substr($t['text'], 1, -1));
}

function short_name(string $name): string
{
    $parts = explode('\\', $name);
    return end($parts);
}

/** A readable name for a middleware or handler argument: new X(), X::class, 'X', $x, a closure. */
function describe(array $s, array $span): string
{
    [$a, $b] = $span;
    $t = $s[$a];
    if (is($t, T_NEW) && isset($s[$a + 1]) && in_array($s[$a + 1]['id'], NAME_TOKENS, true)) {
        return short_name($s[$a + 1]['text']);
    }
    if (in_array($t['id'], [T_FUNCTION, T_FN, T_STATIC], true)) {
        return 'closure';
    }
    // [Foo::class, 'method']
    if ($t['id'] === '[' && isset($s[$a + 6]) && is($s[$a + 2], T_DOUBLE_COLON) && $s[$a + 4]['id'] === ','
        && ($lit = literal($s[$a + 5])) !== null) {
        return short_name($s[$a + 1]['text']) . ':' . $lit;
    }
    if (in_array($t['id'], NAME_TOKENS, true)) {
        $name = short_name($t['text']);
        // With TOKEN_PARSE, the `class` in Foo::class comes back as T_STRING.
        if (isset($s[$a + 2]) && is($s[$a + 1], T_DOUBLE_COLON) && strcasecmp($s[$a + 2]['text'], 'class') === 0) {
            $rest = '';
            if (isset($s[$a + 4]) && $s[$a + 3]['id'] === '.' && ($lit = literal($s[$a + 4])) !== null) {
                $rest = $lit;
            }
            return $name . $rest;
        }
        return $name;
    }
    if (($lit = literal($t)) !== null) {
        return short_name($lit);
    }
    if (is($t, T_VARIABLE)) {
        return $t['text'];
    }
    return implode('', array_map(fn($x) => $x['text'], array_slice($s, $a, min(6, $b - $a + 1))));
}

function route_pattern(array $s, array $span): ?string
{
    if ($span[0] !== $span[1]) {
        return null;
    }
    $lit = literal($s[$span[0]]);
    if ($lit === null || !($lit === '' || $lit[0] === '/' || $lit[0] === '[')) {
        return null;
    }
    return $lit;
}

/** ->add(...)/->addMiddleware(...) chained after $close; other chained calls are skipped. */
function chained_middleware(array $s, int $close): array
{
    $out = [];
    $j = $close + 1;
    $n = count($s);
    while ($j + 2 < $n && is($s[$j], T_OBJECT_OPERATOR) && is($s[$j + 1], T_STRING) && $s[$j + 2]['id'] === '(') {
        $end = closing($s, $j + 2);
        $method = strtolower($s[$j + 1]['text']);
        if ($method === 'add' || $method === 'addmiddleware') {
            foreach (args($s, $j + 2, $end) as $span) {
                $out[] = describe($s, $span);
            }
        }
        $j = $end + 1;
    }
    return $out;
}

function resolve_include(array $s, int $i, string $file, string $root): ?string
{
    $j = $i + 1;
    if (isset($s[$j]) && $s[$j]['id'] === '(') {
        $j++;
    }
    $base = null;
    if (isset($s[$j]) && is($s[$j], T_DIR)) {
        $base = dirname($file);
        $j++;
    } elseif (isset($s[$j + 2]) && is($s[$j], T_STRING, 'dirname') && $s[$j + 1]['id'] === '(' && is($s[$j + 2], T_DIR)) {
        $levels = 1;
        $k = $j + 3;
        if ($s[$k]['id'] === ',' && is($s[$k + 1], T_LNUMBER)) {
            $levels = (int) $s[$k + 1]['text'];
            $k += 2;
        }
        if ($s[$k]['id'] !== ')') {
            return null;
        }
        $base = dirname($file, $levels + 1);
        $j = $k + 1;
    }
    if ($base !== null) {
        if (!isset($s[$j], $s[$j + 1]) || $s[$j]['id'] !== '.' || ($lit = literal($s[$j + 1])) === null) {
            return null;
        }
        $path = $base . $lit;
    } else {
        if (!isset($s[$j]) || ($lit = literal($s[$j])) === null) {
            return null;
        }
        $path = $lit[0] === '/' ? $lit : dirname($file) . '/' . $lit;
    }
    $real = realpath($path);
    // Installed packages (the autoloader) say nothing about the app's own wiring.
    if ($real === false || !str_starts_with($real, $root . '/') || preg_match('#/(vendor|node_modules)/#', $real)) {
        return null;
    }
    return $real;
}

/** [start, end] token spans of every function, method and closure body. */
function function_spans(array $s): array
{
    $out = [];
    $n = count($s);
    for ($i = 0; $i < $n; $i++) {
        if (!is($s[$i], T_FUNCTION)) {
            continue;
        }
        $name = isset($s[$i + 1]) && is($s[$i + 1], T_STRING) ? $s[$i + 1]['text'] : 'closure';
        for ($j = $i + 1; $j < $n && $s[$j]['id'] !== '{' && $s[$j]['id'] !== ';'; $j++) {
            if ($s[$j]['id'] === '(') {
                $j = closing($s, $j);
            }
        }
        if ($j < $n && $s[$j]['id'] === '{') {
            $out[] = ['start' => $j, 'end' => closing($s, $j), 'name' => $name, 'line' => $s[$i]['line']];
        }
    }
    return $out;
}

function scan_file(string $file, string $root): array
{
    $src = file_get_contents($file);
    if ($src === false) {
        throw new RuntimeException('unreadable');
    }
    $s = sig(token_get_all($src, TOKEN_PARSE));
    $n = count($s);
    $res = ['events' => [], 'routes' => [], 'json_writes' => [], 'creates_app' => null, 'gate' => null, 'run_at' => null];
    $groups = [];
    $routes = [];
    for ($i = 0; $i < $n; $i++) {
        $t = $s[$i];
        // Bootstrap: the app is created here.
        if ($res['creates_app'] === null && in_array($t['id'], NAME_TOKENS, true) && isset($s[$i + 2])
            && is($s[$i + 1], T_DOUBLE_COLON) && is($s[$i + 2], T_STRING)
            && preg_match('/(^|\\\\)(AppFactory|Bridge)$/', $t['text'])
            && preg_match('/^create(FromContainer)?$/i', $s[$i + 2]['text'])) {
            $res['creates_app'] = $t['line'];
        }
        if ($res['creates_app'] === null && is($t, T_NEW) && isset($s[$i + 1])
            && in_array($s[$i + 1]['id'], NAME_TOKENS, true) && preg_match('/^\\\\?(Slim\\\\)?App$/', $s[$i + 1]['text'])
            && str_contains($src, 'Slim')) {
            $res['creates_app'] = $t['line'];
        }
        if (in_array($t['id'], [T_REQUIRE, T_REQUIRE_ONCE, T_INCLUDE, T_INCLUDE_ONCE], true)) {
            $target = resolve_include($s, $i, $file, $root);
            if ($target !== null) {
                $res['events'][] = ['type' => 'require', 'target' => $target, 'line' => $t['line'], 'pos' => $i];
            }
            continue;
        }
        if (!is($t, T_VARIABLE) || !isset($s[$i + 3]) || !is($s[$i + 1], T_OBJECT_OPERATOR)
            || !is($s[$i + 2], T_STRING) || $s[$i + 3]['id'] !== '(') {
            continue;
        }
        $method = strtolower($s[$i + 2]['text']);
        $open = $i + 3;
        $close = closing($s, $open);
        $prev = $i > 0 ? $s[$i - 1]['id'] : ';';
        $statement_start = in_array($prev, [';', '{', '}'], true);
        if (($method === 'run' || $method === 'handle') && $res['run_at'] === null && $statement_start) {
            $res['run_at'] = $i;
        }
        // App-level middleware: a statement of its own, or its result assigned ($errorMiddleware = $app->addErrorMiddleware(...)).
        if (in_array($method, APP_CALLS, true) && ($statement_start || $prev === '=')) {
            $a = args($s, $open, $close);
            $kind = match ($method) {
                'adderrormiddleware' => 'error',
                'addroutingmiddleware' => 'routing',
                'addbodyparsingmiddleware' => 'body_parsing',
                default => 'custom',
            };
            $names = $kind === 'custom' ? array_map(fn($span) => describe($s, $span), $a)
                : [str_replace('_', ' ', $kind) . ' (Slim)'];
            $ev = ['type' => 'middleware', 'kind' => $kind, 'names' => $names, 'line' => $t['line'], 'pos' => $i];
            if ($kind === 'error') {
                $ev['args'] = array_map(fn($span) => implode('', array_map(fn($x) => $x['text'], array_slice($s, $span[0], $span[1] - $span[0] + 1))), $a);
            }
            $res['events'][] = $ev;
            continue;
        }
        if (!in_array($method, ROUTE_METHODS, true)) {
            continue;
        }
        $a = args($s, $open, $close);
        if ($method === 'map') {
            if (count($a) < 3 || $s[$a[0][0]]['id'] !== '[') {
                continue;
            }
            $verbs = [];
            for ($k = $a[0][0]; $k <= $a[0][1]; $k++) {
                if (($lit = literal($s[$k])) !== null) {
                    $verbs[] = strtoupper($lit);
                }
            }
            $pattern = route_pattern($s, $a[1]);
            $handler = $a[2];
        } else {
            if (count($a) < 2) {
                continue;
            }
            $verbs = [$method === 'any' ? 'ANY' : strtoupper($method)];
            $pattern = route_pattern($s, $a[0]);
            $handler = $a[1];
        }
        if ($pattern === null) {
            continue;
        }
        $mw = chained_middleware($s, $close);
        if ($method === 'group') {
            $groups[] = ['start' => $open, 'end' => $close, 'pattern' => $pattern, 'middleware' => $mw, 'line' => $t['line']];
            continue;
        }
        $kind = describe($s, $handler);
        $closure_lines = null;
        if ($kind === 'closure') {
            $closure_lines = $s[$handler[1]]['line'] - $s[$handler[0]]['line'] + 1;
        }
        $routes[] = ['pos' => $i, 'line' => $t['line'], 'methods' => $verbs, 'pattern' => $pattern,
            'handler' => $kind, 'closure_lines' => $closure_lines, 'middleware' => $mw];
    }
    // A route's full path and the middleware of every group around it.
    foreach ($routes as $r) {
        $around = array_values(array_filter($groups, fn($g) => $g['start'] < $r['pos'] && $r['pos'] < $g['end']));
        usort($around, fn($x, $y) => $x['start'] <=> $y['start']);
        $path = implode('', array_map(fn($g) => $g['pattern'], $around)) . $r['pattern'];
        $group_mw = array_merge(...array_map(fn($g) => $g['middleware'], $around ?: [['middleware' => []]]));
        $res['routes'][] = ['line' => $r['line'], 'methods' => $r['methods'], 'path' => $path, 'handler' => $r['handler'],
            'closure_lines' => $r['closure_lines'], 'route_middleware' => $r['middleware'], 'group_middleware' => $group_mw,
            'pos' => $r['pos']];
    }
    // Login-looking names in the bootstrap's own code before the app runs.
    if ($res['creates_app'] !== null) {
        $stop = $res['run_at'] ?? $n;
        for ($i = 0; $i < $stop; $i++) {
            $t = $s[$i];
            if (in_array($t['id'], NAME_TOKENS, true) && !(isset($s[$i - 1]) && is($s[$i - 1], T_USE))
                && preg_match(GATE_RE, short_name($t['text']))) {
                $res['gate'] = ['name' => short_name($t['text']), 'line' => $t['line']];
                break;
            }
        }
    }
    // JSON written to a response body, and whether the function around it sets a Content-Type.
    $spans = function_spans($s);
    for ($i = 0; $i < $n; $i++) {
        if (!(is($s[$i], T_OBJECT_OPERATOR) && isset($s[$i + 3]) && is($s[$i + 1], T_STRING, 'write') && $s[$i + 2]['id'] === '(')) {
            continue;
        }
        $close = closing($s, $i + 2);
        $has_json = false;
        for ($k = $i + 3; $k < $close; $k++) {
            if (is($s[$k], T_STRING, 'json_encode')) {
                $has_json = true;
                break;
            }
        }
        if (!$has_json) {
            continue;
        }
        $inner = null;
        foreach ($spans as $sp) {
            if ($sp['start'] < $i && $i < $sp['end'] && ($inner === null || $sp['start'] > $inner['start'])) {
                $inner = $sp;
            }
        }
        $has_ct = false;
        [$from, $to] = $inner ? [$inner['start'], $inner['end']] : [0, $n - 1];
        for ($k = $from; $k <= $to; $k++) {
            if (($lit = literal($s[$k])) !== null && stripos($lit, 'content-type') !== false) {
                $has_ct = true;
                break;
            }
        }
        $res['json_writes'][] = ['line' => $s[$i]['line'], 'function' => $inner['name'] ?? null, 'content_type' => $has_ct];
    }
    return $res;
}

$root = realpath($argv[1] ?? '.');
$files = [];
$errors = [];
foreach (array_slice($argv, 2) as $f) {
    $real = realpath($f);
    if ($real === false) {
        $errors[$f] = 'not found';
        continue;
    }
    try {
        $files[$real] = scan_file($real, $root);
    } catch (Throwable $e) {
        $errors[substr($real, strlen($root) + 1)] = $e->getMessage();
    }
}
$rel = fn(string $p) => substr($p, strlen($root) + 1);

/** A bootstrap's events in run order, with required files inlined (each file once). */
function walk(string $file, array &$files, string $root, array &$seen, int $depth = 0): array
{
    if (isset($seen[$file]) || $depth > 6) {
        return [];
    }
    $seen[$file] = true;
    if (!isset($files[$file])) {
        try {
            $files[$file] = scan_file($file, $root);
        } catch (Throwable) {
            return [];
        }
    }
    $f = $files[$file];
    $items = array_merge(
        array_map(fn($e) => $e + ['file' => $file], $f['events']),
        array_map(fn($r) => ['type' => 'route', 'route' => $r, 'pos' => $r['pos'], 'file' => $file], $f['routes']),
    );
    usort($items, fn($x, $y) => $x['pos'] <=> $y['pos']);
    $out = [];
    foreach ($items as $it) {
        if ($it['type'] === 'require') {
            array_push($out, ...walk($it['target'], $files, $root, $seen, $depth + 1));
        } else {
            $out[] = $it;
        }
    }
    return $out;
}

$apps = [];
$routes_in_app = [];
foreach (array_keys($files) as $file) {
    if ($files[$file]['creates_app'] === null) {
        continue;
    }
    $seen = [];
    $events = walk($file, $files, $root, $seen);
    $middleware = [];
    $routes = [];
    foreach ($events as $e) {
        if ($e['type'] === 'middleware') {
            $middleware[] = ['kind' => $e['kind'], 'names' => $e['names'], 'args' => $e['args'] ?? null,
                'file' => $rel($e['file']), 'line' => $e['line']];
        } elseif ($e['type'] === 'route') {
            $routes[] = $e['route'] + ['file' => $rel($e['file'])];
            $routes_in_app[$e['file'] . ':' . $e['route']['line']] = true;
        }
    }
    $apps[] = ['bootstrap' => $rel($file), 'line' => $files[$file]['creates_app'], 'gate' => $files[$file]['gate'],
        'middleware' => $middleware, 'routes' => array_map(fn($r) => array_diff_key($r, ['pos' => 0]), $routes),
        'files_reached' => array_map($rel, array_keys($seen))];
}

// Routes no bootstrap reaches (a routes file loaded some other way) are still listed.
$orphans = [];
$json = [];
foreach ($files as $file => $f) {
    foreach ($f['routes'] as $r) {
        if (!isset($routes_in_app[$file . ':' . $r['line']])) {
            $orphans[] = array_diff_key($r, ['pos' => 0]) + ['file' => $rel($file)];
        }
    }
    foreach ($f['json_writes'] as $w) {
        $json[] = $w + ['file' => $rel($file)];
    }
}

echo json_encode(['apps' => $apps, 'unreached_routes' => $orphans, 'json_writes' => $json, 'errors' => $errors],
    JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
