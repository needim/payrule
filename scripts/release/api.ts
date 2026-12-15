import ts from "typescript";

// Only the parser can distinguish comments and layout from the same
// characters inside literal types, including URLs and template strings.
const printer = ts.createPrinter(
	{ removeComments: true, newLine: ts.NewLineKind.LineFeed },
	{
		// Compare literal values independently of quote and escape style.
		substituteNode: (_, node) =>
			ts.isStringLiteral(node)
				? ts.factory.createStringLiteral(node.text)
				: node,
	},
);
function normalize(declaration: ts.Declaration) {
	// The declaration list owns const/let/var. Keep that distinction
	// without including sibling variables in this export's comparison.
	const node =
		ts.isVariableDeclaration(declaration) &&
		ts.isVariableDeclarationList(declaration.parent)
			? ts.factory.updateVariableDeclarationList(declaration.parent, [
					declaration,
				])
			: declaration;
	return printer.printNode(
		ts.EmitHint.Unspecified,
		node,
		declaration.getSourceFile(),
	);
}

// Literal options are valid on their own in release notes. They cannot
// establish that a method of the same name exists.
export function readApi(
	file: string,
	previous?: ReadonlyMap<string, string>,
): {
	declarations: Map<string, string>;
	allowedIdentifiers: string[];
	allowedLiterals: string[];
	allowedMembers: string[];
} {
	const names = new Set<string>();
	const literals = new Set(["null", "undefined", "true", "false"]);
	const members = new Set<string>();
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
	// Follow fields, including inherited and optional ones, so a full path
	// like Series.rule.count has to exist in a single build. Each variant
	// of a union can contribute its own fields (HolidayRule.day, for one).
	function collectMembers(owner: string, type: ts.Type, path: ts.Type[]) {
		if (path.includes(type)) return;
		if (type.isUnion()) {
			for (const part of type.types) collectMembers(owner, part, path);
			return;
		}
		if (!type.isIntersection() && !(type.flags & ts.TypeFlags.Object)) return;
		for (const field of type.getProperties()) {
			if (
				!field.declarations?.some(
					(d) => !program.isSourceFileDefaultLibrary(d.getSourceFile()),
				)
			)
				continue;
			const name = `${owner}.${field.getName()}`;
			const value = checker.getTypeOfSymbol(field).getNonNullableType();
			members.add(name);
			if (value.getCallSignatures().length) members.add(`${name}()`);
			else collectMembers(name, value, [...path, type]);
		}
	}
	const targetOf = (symbol: ts.Symbol) =>
		symbol.flags & ts.SymbolFlags.Alias
			? checker.getAliasedSymbol(symbol)
			: symbol;
	const symbols = checker.getExportsOfModule(moduleSymbol);
	// A newly exported helper previously appeared inside its owners' signatures.
	// Still compare it there so an unchanged promotion is purely additive.
	const separate = new Set(
		symbols.filter((s) => !previous || previous.has(s.getName())).map(targetOf),
	);
	function collect(node: ts.Node, dependencies: Set<ts.Symbol>) {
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
		// The bundled declaration can reference helpers that aren't themselves
		// exported. A change to such a helper changes the public signature too.
		const reference = ts.isTypeReferenceNode(node)
			? node.typeName
			: ts.isExpressionWithTypeArguments(node)
				? node.expression
				: ts.isTypeQueryNode(node)
					? node.exprName
					: undefined;
		const helper = reference && checker.getSymbolAtLocation(reference);
		if (
			helper &&
			!separate.has(helper) &&
			helper.declarations?.some(
				(d) =>
					d.parent === source ||
					(ts.isVariableDeclaration(d) && d.parent.parent.parent === source),
			)
		)
			dependencies.add(helper);
		ts.forEachChild(node, (child) => collect(child, dependencies));
	}
	for (const symbol of symbols) {
		const target = targetOf(symbol);
		const typeOnly =
			(target.flags & ts.SymbolFlags.Value) !== 0 &&
			symbol.declarations?.some(ts.isTypeOnlyExportDeclaration);
		names.add(symbol.getName());
		const type =
			target.flags & ts.SymbolFlags.Type
				? checker.getDeclaredTypeOfSymbol(target)
				: checker.getTypeOfSymbol(target);
		// Package-qualified references such as payrule.createEngine().
		members.add(symbol.getName());
		if (
			!typeOnly &&
			target.flags & ts.SymbolFlags.Value &&
			type.getCallSignatures().length
		)
			members.add(`${symbol.getName()}()`);
		collectMembers(symbol.getName(), type, []);
		const parts: string[] = [];
		// Iterating the set also visits newly discovered helpers once, even
		// when their definitions refer to one another.
		const dependencies = new Set([target]);
		for (const dependency of dependencies)
			for (const d of dependency.declarations ?? []) {
				collect(d, dependencies);
				const text = normalize(d);
				parts.push(dependency === target ? text : text.replace(/^export /, ""));
			}
		if (typeOnly) parts.push(`export type { ${symbol.getName()} };`);
		declarations.set(symbol.getName(), parts.join("\n"));
	}
	return {
		declarations,
		allowedIdentifiers: [...names],
		allowedLiterals: [...literals],
		allowedMembers: [...members],
	};
}
