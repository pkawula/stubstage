import ts from 'typescript';

export interface UiTextFinding {
  line: number;
  kind: 'jsx-text' | 'jsx-string' | 'attribute' | 'text';
  text: string;
}

const ATTRS = new Set(['aria-label', 'title', 'placeholder', 'alt']);
const hasLetters = (s: string) => /\p{L}/u.test(s);

/** Stands for `${...}` in a template when its text is looked at. */
const HOLE = '\uFFFC';
/** Prose: a word, white space, then another word (a `${...}` counts as a word, but never two of them alone). */
const PROSE = new RegExp(`\\p{L}+\\s+(?:\\p{L}+|${HOLE})|(?:\\p{L}+|${HOLE})\\s+\\p{L}+`, 'u');
/** The operators whose string operands are code (a comparison), not text. */
const COMPARES = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);

/** Prose in the strings of a plain `.ts` file: any string or template literal that reads as a sentence. Not comments, import/export specifiers, property names, literal types or `===` operands. */
function findTsText(sf: ts.SourceFile): UiTextFinding[] {
  const out: UiTextFinding[] = [];
  const check = (n: ts.Node, text: string) => {
    if (PROSE.test(text)) out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, kind: 'text', text: text.replaceAll(HOLE, '${}') });
  };
  const isCode = (n: ts.Node): boolean => {
    const p = n.parent;
    return (
      ts.isImportDeclaration(p) ||
      ts.isExportDeclaration(p) ||
      ts.isExternalModuleReference(p) ||
      ts.isLiteralTypeNode(p) ||
      ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isEnumMember(p)) && p.name === n) ||
      (ts.isBinaryExpression(p) && COMPARES.has(p.operatorToken.kind))
    );
  };
  const visit = (n: ts.Node) => {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && !isCode(n)) check(n, n.text);
    else if (ts.isTemplateExpression(n)) check(n, n.head.text + n.templateSpans.map((s) => HOLE + s.literal.text).join(''));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * Finds inline UI text. In TSX source: JSX text nodes with letters, `{'literal'}` children (also inside ?: && || ??), and string literals in aria-label/title/placeholder/alt.
 * In plain `.ts` source (a name ending in `.ts`): any string or template literal that reads as prose (`kind: 'text'`). A single word is not flagged (known gap: it looks like a key).
 */
export function findUiText(source: string, fileName = 'x.tsx'): UiTextFinding[] {
  if (/\.ts$/.test(fileName)) return findTsText(ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: UiTextFinding[] = [];
  const add = (node: ts.Node, kind: UiTextFinding['kind'], text: string) =>
    out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, kind, text });
  const literalText = (n: ts.Node): string | undefined =>
    ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => s.literal.text).join('') : undefined;
  /** Literal strings a child expression can show: the literal itself, or the branches of ?: and && || ??. */
  const literalLeaves = (e: ts.Expression): [ts.Node, string][] => {
    if (ts.isParenthesizedExpression(e)) return literalLeaves(e.expression);
    if (ts.isConditionalExpression(e)) return [...literalLeaves(e.whenTrue), ...literalLeaves(e.whenFalse)];
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(e.operatorToken.kind))
      return [...literalLeaves(e.left), ...literalLeaves(e.right)];
    const lit = literalText(e);
    return lit === undefined ? [] : [[e, lit]];
  };
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) {
      const t = n.text.trim();
      if (hasLetters(t)) add(n, 'jsx-text', t);
    } else if (ts.isJsxAttribute(n) && ATTRS.has(n.name.getText(sf)) && n.initializer) {
      const init = n.initializer;
      const lit = ts.isJsxExpression(init) && init.expression ? literalText(init.expression) : literalText(init);
      if (lit !== undefined && hasLetters(lit)) add(n, 'attribute', lit);
    } else if (ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) {
      for (const [node, lit] of literalLeaves(n.expression)) if (hasLetters(lit)) add(node, 'jsx-string', lit);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export interface TopLevelRead {
  line: number;
  /** The message path, for example `editor.starts` or `ai.gen.label`. */
  path: string;
}

/** Array methods that run their callback at once: a message read inside it is read when the module loads. */
const EAGER = new Set(['map', 'filter', 'flatMap', 'forEach', 'reduce', 'some', 'every', 'find', 'findLast', 'sort', 'toSorted']);

/**
 * Reads of a message (a leaf of `en.json`) while a module loads: in a top-level `const`, object, array or call, or in a callback that array methods run
 * at once. Such a read keeps the text of the language at load time, so it goes stale when the language changes. Holding a group is fine
 * (`const t = text.ai`, `const t = text.ai.gen`): leaves are read live. Reads inside functions, classes and getters are fine.
 * `leaves` are the dotted paths of the messages (`flatten(en.json)` keys).
 */
export function findTopLevelTextReads(source: string, leaves: ReadonlySet<string>, fileName = 'x.ts'): TopLevelRead[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  /** Identifiers that stand for a part of the text tree: name to path ('' is the root). */
  const roots = new Map<string, string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !/(^|\/)text(\/text)?$/.test(st.moduleSpecifier.text)) continue;
    const named = st.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const el of named.elements) if ((el.propertyName ?? el.name).text === 'text') roots.set(el.name.text, '');
  }
  if (roots.size === 0) return [];
  const isGroup = (path: string) => [...leaves].some((leaf) => leaf.startsWith(`${path}.`));
  const out: TopLevelRead[] = [];
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  /** The path of a chain `a.b.c` / `a.b['c']` / `a.b[x]` starting at a text root; `dynamic` when an index is not a literal. */
  const chain = (e: ts.Expression): { path: string; dynamic: boolean } | undefined => {
    if (ts.isIdentifier(e)) return roots.has(e.text) ? { path: roots.get(e.text)!, dynamic: false } : undefined;
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return chain(e.expression);
    if (ts.isPropertyAccessExpression(e)) {
      const base = chain(e.expression);
      return base && { path: base.path ? `${base.path}.${e.name.text}` : e.name.text, dynamic: base.dynamic };
    }
    if (ts.isElementAccessExpression(e)) {
      const base = chain(e.expression);
      if (!base) return undefined;
      const arg = e.argumentExpression;
      return ts.isStringLiteralLike(arg) ? { path: base.path ? `${base.path}.${arg.text}` : arg.text, dynamic: base.dynamic } : { path: base.path, dynamic: true };
    }
    return undefined;
  };

  /** `const t = text.ai` makes `t` a group; its reads are looked at like reads of `text.ai`. */
  const alias = (d: ts.VariableDeclaration) => {
    if (!ts.isIdentifier(d.name) || !d.initializer) return;
    const c = chain(d.initializer);
    if (c && !c.dynamic && (c.path === '' || (isGroup(c.path) && !leaves.has(c.path)))) roots.set(d.name.text, c.path);
  };

  const visit = (n: ts.Node, eager: boolean): void => {
    if (!eager) return;
    if (ts.isImportDeclaration(n) || ts.isTypeNode(n) || ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) return;
    if (ts.isClassLike(n)) return;
    if (ts.isFunctionLike(n)) {
      const call = n.parent;
      if (ts.isCallExpression(call) && call.arguments.includes(n as never) && ts.isPropertyAccessExpression(call.expression) && EAGER.has(call.expression.name.text) && ts.isArrowFunction(n)) {
        visit(n.body, true);
      }
      return;
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const c = chain(n);
      if (c) {
        const parent = n.parent;
        const inner = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === n;
        if (!inner && (c.dynamic || leaves.has(c.path))) out.push({ line: line(n), path: c.dynamic ? `${c.path}[...]` : c.path });
        if (!inner) {
          // an index expression can hold more reads
          if (ts.isElementAccessExpression(n)) visit(n.argumentExpression, true);
          return;
        }
      }
    }
    ts.forEachChild(n, (child) => visit(child, true));
  };

  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) alias(d);
    visit(st, true);
  }
  return out;
}
