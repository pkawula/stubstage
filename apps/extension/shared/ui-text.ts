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
