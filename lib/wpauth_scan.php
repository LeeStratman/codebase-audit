<?php
/**
 * Read a WordPress codebase's request entry points from PHP tokens, never running it.
 *
 * Used by the wpauth step (lib/wpauth.py). Arguments: the source root, then the
 * PHP files to scan. For each file it finds:
 *   - add_action('wp_ajax_<action>', …) and add_action('wp_ajax_nopriv_<action>', …):
 *     admin-ajax entry points, the second reachable without logging in;
 *   - add_action('admin_post_<name>', …) and admin_post_nopriv_<name>: form posts
 *     handled through admin-post.php;
 *   - register_rest_route(<namespace>, <route>, <args>): REST endpoints, with the
 *     permission_callback and methods each one declares.
 *
 * For every hook it resolves the callback to a function or method body where it
 * can — a closure written inline, a function name, 'Class::method', [$this,
 * 'method'], [Foo::class, 'method'] — and records which authorization calls that
 * body makes directly: a nonce check (check_ajax_referer, check_admin_referer,
 * wp_verify_nonce), a capability check (current_user_can and friends) or a login
 * check (is_user_logged_in). A body that delegates the check to another function
 * reads here as unchecked, which is why the step calls every finding a lead.
 *
 * For each handler and REST callback it also lists the writes it can see, in the body
 * or one helper deep: WordPress calls that change posts, options, meta, users, terms,
 * comments or files, sending mail or posting elsewhere, and any $obj->insert/update/
 * delete/replace/query. `writes` is null when the callback can't be resolved, so
 * "no writes found" is never confused with "not read".
 *
 * Prints one JSON object: {"hooks": [...], "rest": [...], "errors": {...}}.
 */

declare(strict_types=1);

const SKIP = [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT, T_OPEN_TAG, T_CLOSE_TAG, T_INLINE_HTML];
const NAME_TOKENS = [T_STRING, T_NAME_QUALIFIED, T_NAME_FULLY_QUALIFIED, T_NAME_RELATIVE];
const NONCE_CALLS = ['check_ajax_referer', 'check_admin_referer', 'wp_verify_nonce'];
const CAPABILITY_CALLS = ['current_user_can', 'current_user_can_for_blog', 'user_can', 'author_can', 'is_super_admin'];
const LOGIN_CALLS = ['is_user_logged_in'];
// Calls that change something, so an endpoint making one is not read-only.
const WRITE_CALLS = [
    'wp_insert_post', 'wp_update_post', 'wp_delete_post', 'wp_trash_post', 'wp_untrash_post', 'wp_publish_post',
    'add_option', 'update_option', 'delete_option', 'add_site_option', 'update_site_option', 'delete_site_option',
    'add_post_meta', 'update_post_meta', 'delete_post_meta', 'add_user_meta', 'update_user_meta', 'delete_user_meta',
    'add_term_meta', 'update_term_meta', 'delete_term_meta', 'add_comment_meta', 'update_comment_meta',
    'delete_comment_meta', 'update_metadata', 'add_metadata', 'delete_metadata',
    'wp_insert_user', 'wp_update_user', 'wp_delete_user', 'wp_create_user', 'wp_set_password', 'wp_set_current_user',
    'wp_set_auth_cookie', 'wp_insert_term', 'wp_update_term', 'wp_delete_term', 'wp_set_object_terms',
    'wp_set_post_terms', 'wp_remove_object_terms', 'wp_insert_comment', 'wp_new_comment', 'wp_update_comment',
    'wp_delete_comment', 'wp_insert_attachment', 'wp_handle_upload', 'media_handle_upload', 'media_handle_sideload',
    'move_uploaded_file', 'file_put_contents', 'unlink', 'rename', 'copy', 'mkdir', 'fwrite',
    'wp_mail', 'mail', 'wp_remote_post', 'wp_safe_remote_post', 'wp_schedule_event', 'wp_schedule_single_event',
    'update_field', 'delete_field', 'add_row', 'update_row', 'delete_row',
    '::insert', '::update', '::delete', '::replace', '::query', '::save',
];
// 'wp_ajax_foo' / 'wp_ajax_nopriv_foo' / 'admin_post_foo' / 'admin_post_nopriv_foo'
const HOOK_RE = '/^(wp_ajax|admin_post)(_nopriv)?_(.*)$/';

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

/**
 * Where a callback argument points, as [kind, target]:
 *   closure  the braces of a function written inline; target is the span
 *   name     a function, 'Class::method' or a method name on its own
 *   unknown  a variable or something else this scanner cannot follow
 */
function callback_target(array $s, array $span): array
{
    [$a, $b] = $span;
    $t = $s[$a];
    // function () {...} / fn () => … / static function () {...}
    if (in_array($t['id'], [T_FUNCTION, T_FN, T_STATIC], true)) {
        for ($j = $a; $j <= $b; $j++) {
            if ($s[$j]['id'] === '{') {
                return ['closure', [$j, closing($s, $j)]];
            }
            if (is($s[$j], T_DOUBLE_ARROW)) {           // fn () => expr: the body is the expression
                return ['closure', [$j + 1, $b]];
            }
        }
        return ['unknown', null];
    }
    // 'my_handler' or 'Some_Class::method'
    if (($lit = literal($t)) !== null && $a === $b) {
        return ['name', str_contains($lit, '::') ? short_name_pair($lit) : $lit];
    }
    // [$this, 'method'] / [self::class, 'method'] / [Foo::class, 'method'] / [new Foo, 'method']
    if ($t['id'] === '[' || is($t, T_ARRAY)) {
        $open = $t['id'] === '[' ? $a : $a + 1;
        if (isset($s[$open]) && ($s[$open]['id'] === '[' || $s[$open]['id'] === '(')) {
            $parts = args($s, $open, closing($s, $open));
            if (count($parts) === 2 && ($method = literal($s[$parts[1][0]])) !== null) {
                $first = $s[$parts[0][0]];
                if (is($first, T_VARIABLE) || is($first, T_STATIC)) {
                    return ['name', '::' . $method];      // $this / static: class unknown here
                }
                if (in_array($first['id'], NAME_TOKENS, true)) {
                    return ['name', short_name($first['text']) . '::' . $method];
                }
                if (is($first, T_NEW) && isset($s[$parts[0][0] + 1])) {
                    return ['name', short_name($s[$parts[0][0] + 1]['text']) . '::' . $method];
                }
                return ['name', '::' . $method];
            }
        }
    }
    return ['unknown', null];
}

function short_name_pair(string $lit): string
{
    [$cls, $method] = explode('::', $lit, 2);
    return short_name($cls) . '::' . $method;
}

/** Every named function and method in the file, as name => [start, end] of its braces. */
function callable_spans(array $s): array
{
    $n = count($s);
    $classes = [];
    for ($i = 0; $i < $n; $i++) {
        if ((is($s[$i], T_CLASS) || is($s[$i], T_TRAIT)) && isset($s[$i + 1]) && in_array($s[$i + 1]['id'], NAME_TOKENS, true)) {
            for ($j = $i + 1; $j < $n && $s[$j]['id'] !== '{' && $s[$j]['id'] !== ';'; $j++) {
            }
            if ($j < $n && $s[$j]['id'] === '{') {
                $classes[] = ['name' => $s[$i + 1]['text'], 'start' => $j, 'end' => closing($s, $j)];
            }
        }
    }
    $out = [];
    for ($i = 0; $i < $n; $i++) {
        if (!is($s[$i], T_FUNCTION) || !isset($s[$i + 1]) || !is($s[$i + 1], T_STRING)) {
            continue;
        }
        $name = $s[$i + 1]['text'];
        for ($j = $i + 1; $j < $n && $s[$j]['id'] !== '{' && $s[$j]['id'] !== ';'; $j++) {
            if ($s[$j]['id'] === '(') {
                $j = closing($s, $j);
            }
        }
        if ($j >= $n || $s[$j]['id'] !== '{') {
            continue;                                    // an interface or abstract declaration
        }
        $span = [$j, closing($s, $j)];
        $out[$name] = $span;                             // reachable by bare name too
        foreach ($classes as $c) {
            if ($i > $c['start'] && $i < $c['end']) {
                $out[$c['name'] . '::' . $name] = $span;
                break;
            }
        }
    }
    return $out;
}

/** Which authorization calls a token span makes directly. */
function checks(array $s, array $span): array
{
    [$a, $b] = $span;
    $out = ['nonce' => false, 'capability' => false, 'logged_in' => false];
    for ($j = $a; $j <= $b && $j < count($s); $j++) {
        if (!in_array($s[$j]['id'], NAME_TOKENS, true)) {
            continue;
        }
        $name = strtolower(short_name($s[$j]['text']));
        if (in_array($name, NONCE_CALLS, true)) {
            $out['nonce'] = true;
        } elseif (in_array($name, CAPABILITY_CALLS, true)) {
            $out['capability'] = true;
        } elseif (in_array($name, LOGIN_CALLS, true)) {
            $out['logged_in'] = true;
        }
    }
    return $out;
}

/**
 * The functions and methods a token span calls, by the name the callable index uses:
 * `helper`, `Foo::helper`, or `::helper` for $this->/self::/static::/parent:: where the
 * class is not written out. Used for one hop into a handler's own helpers.
 */
function calls(array $s, array $span): array
{
    [$a, $b] = $span;
    $n = count($s);
    $out = [];
    for ($j = $a; $j <= $b && $j < $n; $j++) {
        if (!in_array($s[$j]['id'], NAME_TOKENS, true) || !isset($s[$j + 1])) {
            continue;
        }
        // Foo::helper() / self::helper() / $this->helper() / $obj->helper()
        if (is($s[$j + 1], T_DOUBLE_COLON) && isset($s[$j + 3]) && in_array($s[$j + 2]['id'], NAME_TOKENS, true)
            && $s[$j + 3]['id'] === '(') {
            $cls = strtolower($s[$j]['text']);
            $out[] = in_array($cls, ['self', 'static', 'parent'], true)
                ? '::' . $s[$j + 2]['text']
                : short_name($s[$j]['text']) . '::' . $s[$j + 2]['text'];
            $j += 2;
            continue;
        }
        if ($s[$j + 1]['id'] === '(' && !is($s[$j - 1] ?? ['id' => 0, 'text' => ''], T_OBJECT_OPERATOR)
            && !is($s[$j - 1] ?? ['id' => 0, 'text' => ''], T_DOUBLE_COLON)) {
            $out[] = $s[$j]['text'];
        }
    }
    // $obj->helper(): the object's class is not known here, so match on the method name.
    for ($j = $a; $j <= $b && $j < $n; $j++) {
        if (is($s[$j], T_OBJECT_OPERATOR) && isset($s[$j + 2]) && in_array($s[$j + 1]['id'], NAME_TOKENS, true)
            && $s[$j + 2]['id'] === '(') {
            $out[] = '::' . $s[$j + 1]['text'];
        }
    }
    return array_values(array_unique($out));
}

/** The value written for an array key inside a span, e.g. 'permission_callback' => __return_true. */
function array_value(array $s, array $span, string $key): ?array
{
    [$a, $b] = $span;
    for ($j = $a; $j < $b; $j++) {
        if (($lit = literal($s[$j])) !== null && $lit === $key && isset($s[$j + 1]) && is($s[$j + 1], T_DOUBLE_ARROW)) {
            $end = $j + 2;
            $depth = 0;
            for ($k = $j + 2; $k <= $b; $k++) {
                $id = $s[$k]['id'];
                if ($id === '(' || $id === '[' || $id === '{') {
                    $depth++;
                } elseif ($id === ')' || $id === ']' || $id === '}') {
                    if ($depth === 0) {
                        break;
                    }
                    $depth--;
                } elseif ($id === ',' && $depth === 0) {
                    break;
                }
                $end = $k;
            }
            return [$j + 2, $end];
        }
    }
    return null;
}

function describe_span(array $s, array $span): string
{
    [$a, $b] = $span;
    $parts = [];
    for ($j = $a; $j <= $b && $j < count($s) && $j - $a < 8; $j++) {
        $parts[] = $s[$j]['text'];
    }
    $text = trim(implode('', $parts));
    return $text === '' ? '?' : $text;
}

/**
 * A value as a report should read it: a string literal unquoted, a closure as
 * "closure", a list of literals joined, a name on its own, anything else by its
 * tokens. Raw token text has had its whitespace dropped, so it reads badly.
 */
function describe_value(array $s, array $span): string
{
    [$a, $b] = $span;
    if ($a === $b && ($lit = literal($s[$a])) !== null) {
        return $lit;
    }
    if (in_array($s[$a]['id'], [T_FUNCTION, T_FN, T_STATIC], true)) {
        return 'closure';
    }
    if ($a === $b && in_array($s[$a]['id'], NAME_TOKENS, true)) {
        return short_name($s[$a]['text']);
    }
    if ($s[$a]['id'] === '[' || is($s[$a], T_ARRAY)) {
        $open = $s[$a]['id'] === '[' ? $a : $a + 1;
        if (isset($s[$open]) && ($s[$open]['id'] === '[' || $s[$open]['id'] === '(')) {
            $vals = [];
            foreach (args($s, $open, closing($s, $open)) as $part) {
                $vals[] = describe_value($s, $part);
            }
            return implode(', ', $vals);
        }
    }
    // [Foo::class, 'method'] and the like: callback_target already names these.
    [$kind, $target] = callback_target($s, $span);
    if ($kind === 'name' && is_string($target)) {
        return ltrim($target, ':');
    }
    return describe_span($s, $span);
}

/** How many times a key appears in a span: tells a multi-method route array from a single one. */
function count_key(array $s, array $span, string $key): int
{
    [$a, $b] = $span;
    $count = 0;
    for ($j = $a; $j < $b; $j++) {
        if (($lit = literal($s[$j])) !== null && $lit === $key && isset($s[$j + 1]) && is($s[$j + 1], T_DOUBLE_ARROW)) {
            $count++;
        }
    }
    return $count;
}

function scan_file(string $file): array
{
    $src = file_get_contents($file);
    if ($src === false) {
        throw new RuntimeException('unreadable');
    }
    $s = sig(token_get_all($src, TOKEN_PARSE));
    $n = count($s);
    $spans = callable_spans($s);
    $hooks = [];
    $rest = [];

    for ($i = 0; $i < $n; $i++) {
        if (!in_array($s[$i]['id'], NAME_TOKENS, true) || !isset($s[$i + 1]) || $s[$i + 1]['id'] !== '(') {
            continue;
        }
        $fn = strtolower(short_name($s[$i]['text']));
        $open = $i + 1;
        $close = closing($s, $open);
        $parts = args($s, $open, $close);

        if (($fn === 'add_action' || $fn === 'add_filter') && count($parts) >= 2) {
            $hook = literal($s[$parts[0][0]]);
            if ($hook === null || $parts[0][0] !== $parts[0][1] || !preg_match(HOOK_RE, $hook, $m)) {
                continue;
            }
            [$kind, $target] = callback_target($s, $parts[1]);
            $hooks[] = [
                'hook' => $hook,
                'family' => $m[1],                       // wp_ajax | admin_post
                'nopriv' => $m[2] !== '',
                'action' => $m[3],
                'callback' => $kind === 'closure' ? 'closure' : ($target ?? describe_span($s, $parts[1])),
                'callback_kind' => $kind,
                'inline_checks' => $kind === 'closure' ? checks($s, $target) : null,
                'inline_calls' => $kind === 'closure' ? calls($s, $target) : null,
                'line' => $s[$i]['line'],
            ];
        } elseif ($fn === 'register_rest_route' && count($parts) >= 2) {
            $ns = literal($s[$parts[0][0]]);
            $route = literal($s[$parts[1][0]]);
            $argspan = $parts[2] ?? null;
            $perm = $argspan ? array_value($s, $argspan, 'permission_callback') : null;
            $methods = $argspan ? array_value($s, $argspan, 'methods') : null;
            $cbspan = $argspan ? array_value($s, $argspan, 'callback') : null;
            [$cbkind, $cbtarget] = $cbspan ? callback_target($s, $cbspan) : ['unknown', null];
            $resolved = $argspan !== null
                && ($s[$argspan[0]]['id'] === '[' || is($s[$argspan[0]], T_ARRAY));
            $rest[] = [
                'namespace' => $ns ?? describe_value($s, $parts[0]),
                'route' => $route ?? describe_value($s, $parts[1]),
                'methods' => $methods ? describe_value($s, $methods) : null,
                'permission_callback' => $perm ? describe_value($s, $perm) : null,
                'args_resolved' => $resolved,
                'configs' => $argspan ? max(1, count_key($s, $argspan, 'methods')) : 1,
                'callback' => $cbkind === 'closure' ? 'closure' : $cbtarget,
                'callback_kind' => $cbkind,
                'inline_calls' => $cbkind === 'closure' ? calls($s, $cbtarget) : null,
                'line' => $s[$i]['line'],
            ];
        }
    }
    $bodies = [];
    foreach ($spans as $name => $span) {
        $bodies[$name] = ['checks' => checks($s, $span), 'calls' => calls($s, $span)];
    }
    return ['hooks' => $hooks, 'rest' => $rest, 'bodies' => $bodies];
}

$root = realpath($argv[1] ?? '.');
$errors = [];
$files = [];
foreach (array_slice($argv, 2) as $f) {
    $real = realpath($f);
    if ($real === false) {
        $errors[$f] = 'not found';
        continue;
    }
    try {
        $files[$real] = scan_file($real);
    } catch (Throwable $e) {
        $errors[substr($real, strlen($root) + 1)] = $e->getMessage();
    }
}
$rel = fn(string $p) => substr($p, strlen($root) + 1);

// One index of every callable in the target, so a hook registered in one file can
// be resolved to a handler defined in another.
$by_name = [];
$by_method = [];
foreach ($files as $file => $f) {
    foreach ($f['bodies'] as $name => $body) {
        $by_name[$name] = $body + ['file' => $rel($file)];
        if (str_contains($name, '::')) {
            [, $m] = explode('::', $name, 2);
            $by_method[$m][] = $name;
        }
    }
}

/**
 * The body a callable name points at, or null. A method name on its own
 * ([$this, 'method'], $obj->method()) is taken only when one class in the target
 * has a method of that name, so an ambiguous name resolves to nothing.
 */
function body_of(string $name, array $by_name, array $by_method): ?array
{
    if (isset($by_name[$name])) {
        return $by_name[$name];
    }
    if (str_starts_with($name, '::')) {
        $m = substr($name, 2);
        if (isset($by_method[$m]) && count($by_method[$m]) === 1) {
            return $by_name[$by_method[$m][0]];
        }
    }
    return null;
}

/**
 * A handler's own checks plus one hop: a check inside a helper the handler calls
 * counts, and the returned `via` list names the helpers that supplied one. One hop
 * only, so a helper that delegates further still reads as unchecked. Whether the
 * helper runs before the work, or on every path through the handler, is not
 * followed, which is one reason the step calls each finding a lead.
 */
function effective_checks(array $body, array $by_name, array $by_method): array
{
    $checks = $body['checks'];
    $via = [];
    foreach ($body['calls'] ?? [] as $callee) {
        if ($checks['nonce'] && $checks['capability']) {
            break;
        }
        $helper = body_of($callee, $by_name, $by_method);
        if ($helper === null) {
            continue;
        }
        $gained = false;
        foreach (['nonce', 'capability', 'logged_in'] as $k) {
            if (!$checks[$k] && $helper['checks'][$k]) {
                $checks[$k] = true;
                $gained = true;
            }
        }
        if ($gained) {
            $via[] = ltrim($callee, ':');
        }
    }
    return [$checks, $via];
}

/**
 * The writes a body makes, itself or in a helper it calls (one hop), by call name.
 * A method called on an object whose class isn't known matches on the method name.
 */
function writes_of(array $calls, array $by_name, array $by_method): array
{
    $is_write = fn(string $c) => in_array(strtolower(str_contains($c, '::') ? '::' . explode('::', $c, 2)[1] : $c),
        WRITE_CALLS, true);
    $found = array_filter($calls, $is_write);
    foreach ($calls as $callee) {
        $helper = body_of($callee, $by_name, $by_method);
        if ($helper !== null) {
            $found = array_merge($found, array_filter($helper['calls'] ?? [], $is_write));
        }
    }
    return array_values(array_unique(array_map(fn($c) => ltrim($c, ':'), $found)));
}

/** A callback's calls, resolved through the index, or null when it can't be followed. */
function callback_calls(string $kind, $callback, ?array $inline, array $by_name, array $by_method): ?array
{
    if ($kind === 'closure') {
        return $inline ?? [];
    }
    if ($kind === 'name' && is_string($callback)) {
        $body = body_of($callback, $by_name, $by_method);
        return $body === null ? null : ($body['calls'] ?? []);
    }
    return null;
}

$hooks_out = [];
foreach ($files as $file => $f) {
    foreach ($f['hooks'] as $h) {
        $resolved = null;
        $via = [];
        if ($h['callback_kind'] === 'closure') {
            [$resolved, $via] = effective_checks(
                ['checks' => $h['inline_checks'], 'calls' => $h['inline_calls']], $by_name, $by_method);
        } elseif ($h['callback_kind'] === 'name') {
            $body = body_of($h['callback'], $by_name, $by_method);
            if ($body !== null) {
                [$resolved, $via] = effective_checks($body, $by_name, $by_method);
            }
        }
        $calls = callback_calls($h['callback_kind'], $h['callback'], $h['inline_calls'], $by_name, $by_method);
        unset($h['inline_checks'], $h['inline_calls']);
        $hooks_out[] = $h + ['file' => $rel($file), 'checks' => $resolved,
            'via' => $via ? implode(', ', $via) : null,
            'writes' => $calls === null ? null : writes_of($calls, $by_name, $by_method)];
    }
}

$rest_out = [];
foreach ($files as $file => $f) {
    foreach ($f['rest'] as $r) {
        $calls = callback_calls($r['callback_kind'], $r['callback'], $r['inline_calls'], $by_name, $by_method);
        unset($r['inline_calls']);
        $rest_out[] = $r + ['file' => $rel($file),
            'writes' => $calls === null ? null : writes_of($calls, $by_name, $by_method)];
    }
}

echo json_encode(['hooks' => $hooks_out, 'rest' => $rest_out, 'errors' => $errors],
    JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
