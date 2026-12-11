<?php
/**
 * Count each PHP class's groups of methods (lack of cohesion, LCOM) without running it.
 *
 * Used by the phpmetrics step (lib/audit.py). Arguments: the PHP files to read.
 * phpmetrics' own LcomVisitor links two methods only through `$this->prop` and
 * `$this->method()`, so a class written with static methods (self::x(), static::$y)
 * reads as one group per method however tightly its methods call each other. This
 * counts the same graph — methods and properties as nodes, a use as an edge, getters
 * and setters left out as phpmetrics does — and also links:
 *   - self::m(), static::m() and OwnClass::m(), first-class callables included;
 *   - self::$p, static::$p and OwnClass::$p;
 *   - callbacks naming a method of the class: [$this, 'm'], [self::class, 'm'],
 *     [static::class, 'm'], [__CLASS__, 'm'], [OwnClass::class, 'm'], 'OwnClass::m'
 *     (how WordPress hooks, settings fields and usort reach a method);
 *   - promoted constructor parameters, as properties.
 *
 * It also counts the lines of markup in the class (inline HTML, and string literals
 * holding a tag), which raise phpmetrics' line count without adding logic.
 *
 * Prints one JSON object: {"classes": {fqcn: {lcom, methods, static_methods, groups,
 * markup_lines}}, "errors": {file: message}}. `groups` lists the methods of each group.
 */

declare(strict_types=1);

require dirname(__DIR__) . '/vendor/autoload.php';

use PhpParser\Node;
use PhpParser\Node\Expr;
use PhpParser\Node\Scalar;
use PhpParser\Node\Stmt;
use PhpParser\NodeFinder;
use PhpParser\NodeTraverser;
use PhpParser\NodeVisitor\NameResolver;
use PhpParser\ParserFactory;

/** Union-find over node keys ("m:name" for a method, "p:name" for a property). */
final class Groups
{
    private array $parent = [];

    public function add(string $k): void
    {
        $this->parent[$k] ??= $k;
    }

    public function find(string $k): string
    {
        $this->add($k);
        while ($this->parent[$k] !== $k) {
            $k = $this->parent[$k] = $this->parent[$this->parent[$k]];
        }
        return $k;
    }

    public function join(string $a, string $b): void
    {
        $this->parent[$this->find($a)] = $this->find($b);
    }
}

/** A getter (only `return $this->x;`) or setter (only `$this->x = $param;`, maybe `return $this;`), as phpmetrics leaves out. */
function is_accessor(Stmt\ClassMethod $m): bool
{
    $stmts = $m->stmts ?? [];
    if (count($stmts) === 1 && $stmts[0] instanceof Stmt\Return_ && $stmts[0]->expr instanceof Expr\PropertyFetch
        && count($m->params) === 0) {
        return true;
    }
    if (count($m->params) !== 1 || !$stmts || count($stmts) > 2) {
        return false;
    }
    $first = $stmts[0];
    $set = $first instanceof Stmt\Expression && $first->expr instanceof Expr\Assign
        && $first->expr->var instanceof Expr\PropertyFetch && $first->expr->expr instanceof Expr\Variable;
    $tail = count($stmts) === 1 || ($stmts[1] instanceof Stmt\Return_ && $stmts[1]->expr instanceof Expr\Variable
        && $stmts[1]->expr->name === 'this');
    return $set && $tail;
}

/** Whether a class reference (self, static, or a resolved name) means this class. */
function is_own(Node $class, string $fqcn): bool
{
    if (!$class instanceof Node\Name) {
        return false;
    }
    $name = strtolower($class->toString());
    if ($name === 'self' || $name === 'static') {
        return true;
    }
    $resolved = $class->getAttribute('resolvedName');
    $full = strtolower(ltrim(($resolved instanceof Node\Name ? $resolved->toString() : $class->toString()), '\\'));
    return $full === strtolower($fqcn);
}

/** A literal identifier: the name in `->name` or `::name`, else null. */
function ident($name): ?string
{
    return $name instanceof Node\Identifier || $name instanceof Node\VarLikeIdentifier ? $name->toString() : null;
}

/** For a callback written as an array or a string, the method of this class it names, else null. */
function callback_target(Node $node, string $fqcn): ?string
{
    if ($node instanceof Expr\Array_ && count($node->items) === 2 && $node->items[0] && $node->items[1]) {
        [$who, $what] = [$node->items[0]->value, $node->items[1]->value];
        if (!$what instanceof Scalar\String_) {
            return null;
        }
        $mine = ($who instanceof Expr\Variable && $who->name === 'this')
            || ($who instanceof Expr\ClassConstFetch && ident($who->name) === 'class' && is_own($who->class, $fqcn))
            || ($who instanceof Scalar\MagicConst\Class_)
            || ($who instanceof Scalar\String_ && strtolower(ltrim($who->value, '\\')) === strtolower($fqcn));
        return $mine ? $what->value : null;
    }
    if ($node instanceof Scalar\String_ && str_contains($node->value, '::')) {
        [$cls, $method] = explode('::', $node->value, 2);
        $short = substr($fqcn, (int) strrpos('\\' . $fqcn, '\\'));
        $cls = strtolower(ltrim($cls, '\\'));
        return ($cls === strtolower($fqcn) || $cls === strtolower($short)) ? $method : null;
    }
    return null;
}

/** Lines of markup in the class: inline HTML, and string literals that hold a tag. */
function markup_lines(Stmt\ClassLike $class, NodeFinder $finder): int
{
    $lines = [];
    foreach ($finder->find($class, fn(Node $n) => $n instanceof Stmt\InlineHTML
        || (($n instanceof Scalar\String_ || $n instanceof Scalar\InterpolatedString)
            && preg_match('/<\/?[a-z][a-z0-9-]*[\s>\/]/i', $n instanceof Scalar\String_ ? $n->value
                : implode('', array_map(fn($p) => $p instanceof Node\InterpolatedStringPart ? $p->value : '', $n->parts)))))
             as $n) {
        for ($l = $n->getStartLine(); $l <= $n->getEndLine(); $l++) {
            $lines[$l] = true;
        }
    }
    return count($lines);
}

function scan_class(Stmt\ClassLike $class, NodeFinder $finder): array
{
    $fqcn = ltrim($class->namespacedName?->toString() ?? (string) $class->name, '\\');
    $g = new Groups();
    $methods = array_values(array_filter($class->getMethods(), fn($m) => !is_accessor($m)));
    $static = 0;
    foreach ($methods as $m) {
        $from = 'm:' . strtolower($m->name->toString());
        $g->add($from);
        $static += $m->isStatic() ? 1 : 0;
        if ($m->name->toLowerString() === '__construct') {
            foreach ($m->params as $p) {
                if ($p->flags && $p->var instanceof Expr\Variable && is_string($p->var->name)) {
                    $g->join($from, 'p:' . $p->var->name);
                }
            }
        }
        foreach ($finder->find($m->stmts ?? [], fn() => true) as $n) {
            $to = null;
            if (($n instanceof Expr\PropertyFetch || $n instanceof Expr\NullsafePropertyFetch)
                && $n->var instanceof Expr\Variable && $n->var->name === 'this' && ($id = ident($n->name))) {
                $to = 'p:' . $id;
            } elseif (($n instanceof Expr\MethodCall || $n instanceof Expr\NullsafeMethodCall)
                && $n->var instanceof Expr\Variable && $n->var->name === 'this' && ($id = ident($n->name))) {
                $to = 'm:' . strtolower($id);
            } elseif ($n instanceof Expr\StaticCall && is_own($n->class, $fqcn) && ($id = ident($n->name))) {
                $to = 'm:' . strtolower($id);
            } elseif ($n instanceof Expr\StaticPropertyFetch && is_own($n->class, $fqcn) && ($id = ident($n->name))) {
                $to = 'p:' . $id;
            } elseif (($id = callback_target($n, $fqcn)) !== null) {
                $to = 'm:' . strtolower($id);
            }
            if ($to !== null) {
                $g->join($from, $to);
            }
        }
    }
    $groups = [];
    foreach ($methods as $m) {
        $groups[$g->find('m:' . strtolower($m->name->toString()))][] = $m->name->toString();
    }
    usort($groups, fn($a, $b) => count($b) <=> count($a));
    return [$fqcn, [
        'lcom' => count($groups),
        'methods' => count($class->getMethods()),
        'static_methods' => $static,
        'groups' => array_slice($groups, 0, 12),
        'markup_lines' => markup_lines($class, $finder),
    ]];
}

$parser = (new ParserFactory())->createForNewestSupportedVersion();
$finder = new NodeFinder();
$out = ['classes' => [], 'errors' => []];
foreach (array_slice($argv, 1) as $file) {
    try {
        $ast = $parser->parse((string) file_get_contents($file)) ?? [];
        $traverser = new NodeTraverser(new NameResolver(null, ['replaceNodes' => false]));
        $ast = $traverser->traverse($ast);
        foreach ($finder->find($ast, fn(Node $n) => $n instanceof Stmt\Class_ || $n instanceof Stmt\Trait_) as $class) {
            if ($class->name === null) {
                continue;
            }
            [$name, $row] = scan_class($class, $finder);
            $out['classes'][$name] = $row;
        }
    } catch (Throwable $e) {
        $out['errors'][$file] = $e->getMessage();
    }
}
echo json_encode($out, JSON_UNESCAPED_SLASHES), "\n";
