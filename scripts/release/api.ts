import ts from "typescript";

/** Declarations without comments or layout, so only real changes differ. */
const normalize = (text: string) =>
	text
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\/\/[^\n]*/g, "")
		.replace(/\s+/g, " ")
		.replace(/\s*([{}();,:<>=|&?[\]])\s*/g, "$1")
		.replace(/;}/g, "}")
		.trim();

// Literal options are valid on their own in release notes. They cannot
// establish that a method of the same name exists.
export function readApi(file: string): {
	declarations: Map<string, string>;
	allowedIdentifiers: string[];
	allowedLiterals: string[];
} {
	const names = new Set<string>();
	const literals = new Set(["null", "undefined", "true", "false"]);
	const program = ts.createProgram([file], {
		noEmit: true,
		skipLibCheck: true,
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
	});
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(file);
	const moduleSymbol = source && checker.getSymbolAtLocation(source);
	if (!moduleSymbol) throw new Error(`No module in ${file}`);
	const declarations = new Map<string, string>();
	function collect(node: ts.Node) {
		if (
			(ts.isMethodSignature(node) ||
				ts.isPropertySignature(node) ||
				ts.isMethodDeclaration(node) ||
				ts.isPropertyDeclaration(node)) &&
			(ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
		)
			names.add(node.name.text);
		if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal))
			literals.add(node.literal.text);
		if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName))
			names.add(node.typeName.text);
		ts.forEachChild(node, collect);
	}
	for (const symbol of checker.getExportsOfModule(moduleSymbol)) {
		const target =
			symbol.flags & ts.SymbolFlags.Alias
				? checker.getAliasedSymbol(symbol)
				: symbol;
		names.add(symbol.getName());
		for (const d of target.declarations ?? []) collect(d);
		const text = (target.declarations ?? [])
			.map((d) => normalize(d.getText()))
			.join("\n");
		declarations.set(symbol.getName(), text);
	}
	return {
		declarations,
		allowedIdentifiers: [...names],
		allowedLiterals: [...literals],
	};
}
