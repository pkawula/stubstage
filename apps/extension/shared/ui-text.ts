import ts from 'typescript';

export interface UiTextFinding {
  line: number;
  kind: 'jsx-text' | 'jsx-string' | 'attribute';
  text: string;
}

const ATTRS = new Set(['aria-label', 'title', 'placeholder', 'alt']);
const hasLetters = (s: string) => /\p{L}/u.test(s);

/** Finds inline UI text in TSX source: JSX text nodes with letters, `{'literal'}` children (also inside ?: && || ??), and string literals in aria-label/title/placeholder/alt. */
export function findUiText(source: string, fileName = 'x.tsx'): UiTextFinding[] {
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

/** Strings that cannot move into shared/text/en.ts. Key: path relative to apps/extension. */
export const ALLOWLIST: Record<string, string> = {
  'entrypoints/popup/index.html': '<title> in static HTML cannot import TS (issue 58 handles it with the manifest)',
  'entrypoints/options/index.html': '<title> in static HTML cannot import TS (issue 58 handles it with the manifest)',
  'entrypoints/sidepanel/index.html': '<title> in static HTML cannot import TS (issue 58 handles it with the manifest)',
};
