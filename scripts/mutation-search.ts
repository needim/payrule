import ts from "typescript";

// An update inside a binary search can be mutated even though its loop
// header is excluded. Check the shrinking interval in the temporary copy
// so an invalid update fails the calling test instead of hanging its worker.
export function guardSearches(source: string): string {
	const tree = ts.createSourceFile("copy.ts", source, ts.ScriptTarget.Latest);
	const inserts: { at: number; code: string }[] = [];
	function guard(loop: ts.ForStatement) {
		const { initializer, condition, incrementor, statement } = loop;
		if (
			incrementor ||
			!initializer ||
			!ts.isVariableDeclarationList(initializer) ||
			initializer.declarations.length !== 1 ||
			!condition ||
			!ts.isBinaryExpression(condition) ||
			condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
			!ts.isIdentifier(condition.left) ||
			!ts.isIdentifier(condition.right) ||
			!ts.isBlock(statement)
		)
			return;
		const upper = initializer.declarations[0];
		if (
			!upper?.initializer ||
			upper.name.getText(tree) !== condition.right.text
		)
			return;
		// The upper bound is either exclusive (length) or inclusive (length - 1).
		let bound = upper.initializer;
		if (
			ts.isBinaryExpression(bound) &&
			bound.operatorToken.kind === ts.SyntaxKind.MinusToken &&
			bound.right.getText(tree) === "1"
		)
			bound = bound.left;
		if (!ts.isPropertyAccessExpression(bound) || bound.name.text !== "length")
			return;
		const width = `${condition.right.text} - ${condition.left.text}`;
		inserts.push(
			{ at: initializer.end, code: ", __previousWidth = Infinity" },
			{
				at: statement.getStart(tree) + 1,
				code: `if (${width} >= __previousWidth) throw new Error("Binary search interval did not shrink (${width})"); __previousWidth = ${width};`,
			},
		);
	}
	function visit(node: ts.Node) {
		if (ts.isForStatement(node)) guard(node);
		// countBefore passes an explicit upper bound. Lazy callers omit it.
		// An unresolved business-day count still bounds its own segment,
		// even before the last original has set the segment's end date.
		if (
			ts.isFunctionDeclaration(node) &&
			node.asteriskToken &&
			node.name?.text === "originalDays" &&
			node.body
		) {
			inserts.push({
				at: node.body.getStart(tree) + 1,
				code: `if (arguments[1] === Infinity && segments.some(s => s.rule && s.to === Infinity && !pending?.has(s))) {
					throw new Error("Cannot count an open series without a cutoff");
				}`,
			});
		}
		ts.forEachChild(node, visit);
	}
	visit(tree);
	for (const { at, code } of inserts.reverse())
		source = source.slice(0, at) + code + source.slice(at);
	return source;
}
