import ts from 'typescript';

function extractScriptBlocks(filePath, text) {
  if (!filePath.endsWith('.vue')) return [text];
  const blocks = [];
  for (const match of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) blocks.push(match[1]);
  return blocks;
}

export function collectModuleSpecifiers(filePath, text, strict = false) {
  const results = [];
  if (filePath.endsWith('.css')) {
    for (const match of text.matchAll(/@import\s+(?:url\()?\s*(['"])([^'"]+)\1/g)) {
      results.push({ specifier: match[2], typeOnly: false });
    }
    return results;
  }
  for (const block of extractScriptBlocks(filePath, text)) {
    const source = ts.createSourceFile(filePath, block, ts.ScriptTarget.Latest, true);
    if (strict) {
      for (const ref of source.typeReferenceDirectives) {
        results.push({ specifier: ref.fileName, typeOnly: true });
      }
    }
    const visit = (node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        results.push({
          specifier: node.moduleSpecifier.text,
          typeOnly: Boolean(node.importClause?.isTypeOnly),
        });
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        results.push({
          specifier: node.moduleSpecifier.text,
          typeOnly: Boolean(node.isTypeOnly),
        });
      } else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (strict && ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
        node.arguments.length > 0 &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        results.push({ specifier: node.arguments[0].text, typeOnly: false });
      } else if (strict && ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)) {
        results.push({ specifier: node.argument.literal.text, typeOnly: true });
      } else if (strict && ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression &&
        ts.isStringLiteralLike(node.moduleReference.expression)) {
        results.push({ specifier: node.moduleReference.expression.text, typeOnly: node.isTypeOnly });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return results;
}
