/**
 * The API reference, read from the library's source with the TypeScript compiler: every
 * export of src/index.ts with its signature, its TSDoc and, for interfaces, its fields. The
 * docs site imports it as `virtual:payrule-api`, so the reference is never written by hand and
 * can't drift from the code.
 */
import { basename, resolve } from "node:path";
import ts from "typescript";
import { MODULES } from "../src/site/api-sections.ts";

const sections: Record<string, string> = {
	api: "engine",
	records: "series",
	weekdays: "rule",
	patch: "series",
	holidays: "business",
};
function section(file: string) {
	const id = basename(file, ".ts");
	const key = file.includes("/locales/") ? "describe" : (sections[id] ?? id);
	if (!Object.hasOwn(MODULES, key))
		throw new Error(`Missing API section for ${file}`);
	return key;
}

export interface ApiMember {
	name: string;
	type: string;
	optional: boolean;
	doc: string;
}

export interface ApiEntry {
	name: string;
	kind: "function" | "interface" | "type" | "class" | "constant";
	/** The API section, like "series". */
	module: string;
	/** TypeScript, as it would appear in a .d.ts. */
	signature: string;
	doc: string;
	examples: string[];
	members: ApiMember[];
}

/** Only the fields the browser renders. The raw declarations stay in the build. */
export interface HighlightedEntry extends Pick<
	ApiEntry,
	"name" | "kind" | "module" | "doc"
> {
	html: string;
	examples: { title: string; html: string }[];
	members: { name: string; doc: string; html: string }[];
}

const FORMAT =
	ts.TypeFormatFlags.NoTruncation |
	ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

/** The declaration's own text, without its body or comments. */
function headOf(node: ts.Node, source: ts.SourceFile): string {
	const printer = ts.createPrinter({ removeComments: true });
	if (ts.isFunctionDeclaration(node)) {
		const head = ts.factory.updateFunctionDeclaration(
			node,
			node.modifiers?.filter((m) => m.kind !== ts.SyntaxKind.ExportKeyword),
			node.asteriskToken,
			node.name,
			node.typeParameters,
			node.parameters,
			node.type,
			undefined,
		);
		return printer.printNode(ts.EmitHint.Unspecified, head, source);
	}
	return printer
		.printNode(ts.EmitHint.Unspecified, node, source)
		.replace(/^export (declare )?/, "");
}

export function readApi(root: string): ApiEntry[] {
	const entry = resolve(root, "src/index.ts");
	const program = ts.createProgram([entry], {
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		strict: true,
		noEmit: true,
		skipLibCheck: true,
	});
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(entry);
	const moduleSymbol = source && checker.getSymbolAtLocation(source);
	if (!moduleSymbol) throw new Error(`No module at ${entry}`);

	const entries: ApiEntry[] = [];
	for (const exported of checker.getExportsOfModule(moduleSymbol)) {
		const symbol =
			exported.flags & ts.SymbolFlags.Alias
				? checker.getAliasedSymbol(exported)
				: exported;
		const declarations = symbol.declarations ?? [];
		const first = declarations[0];
		if (!first) continue;
		const file = first.getSourceFile();
		const doc = ts.displayPartsToString(
			symbol.getDocumentationComment(checker),
		);
		const examples = symbol
			.getJsDocTags(checker)
			.filter((tag) => tag.name === "example")
			// As written: code, or a title line and a ```ts fence (vite.config.ts splits them).
			.map((tag) => ts.displayPartsToString(tag.text).trim());
		const base = {
			name: exported.getName(),
			module: section(file.fileName),
			doc,
			examples,
			members: [] as ApiMember[],
		};

		if (ts.isFunctionDeclaration(first)) {
			// Overloads first; the implementation's signature only when it's alone.
			const heads = declarations.filter(
				(d) =>
					ts.isFunctionDeclaration(d) && (!d.body || declarations.length === 1),
			);
			entries.push({
				...base,
				kind: "function",
				signature: heads
					.map((d) => `${headOf(d, file).replace(/;$/, "")};`)
					.join("\n"),
			});
		} else if (ts.isInterfaceDeclaration(first)) {
			const type = checker.getDeclaredTypeOfSymbol(symbol);
			const members = checker.getPropertiesOfType(type).map((property) => {
				const declaration =
					property.valueDeclaration ?? property.declarations?.[0];
				const optional = (property.flags & ts.SymbolFlags.Optional) !== 0;
				const type = clean(
					checker.typeToString(
						checker.getTypeOfSymbolAtLocation(property, declaration ?? first),
						declaration,
						FORMAT,
					),
				);
				return {
					name: property.getName(),
					// `?` already says it may be missing.
					type: optional ? type.replace(/ \| undefined$/, "") : type,
					optional,
					doc: ts.displayPartsToString(
						property.getDocumentationComment(checker),
					),
				};
			});
			entries.push({
				...base,
				kind: "interface",
				signature: headOf(first, file),
				members,
			});
		} else if (ts.isTypeAliasDeclaration(first)) {
			entries.push({ ...base, kind: "type", signature: headOf(first, file) });
		} else if (ts.isClassDeclaration(first)) {
			const name = base.name;
			const ctor = first.members.find(ts.isConstructorDeclaration);
			const params = ctor
				? ctor.parameters.map((p) => p.getText(file)).join(", ")
				: "";
			const fields = first.members
				.filter(ts.isPropertyDeclaration)
				.map((p) => `\t${clean(p.getText(file))}`);
			entries.push({
				...base,
				kind: "class",
				signature: `class ${name} extends Error {\n${fields.join("\n")}\n\tconstructor(${params});\n}`,
			});
		} else if (ts.isVariableDeclaration(first)) {
			const type = checker.getTypeOfSymbolAtLocation(symbol, first);
			entries.push({
				...base,
				kind: "constant",
				signature: `const ${base.name}: ${clean(checker.typeToString(type, first, FORMAT))};`,
			});
		}
	}

	const order = Object.keys(MODULES);
	return entries.sort(
		(a, b) =>
			order.indexOf(a.module) - order.indexOf(b.module) ||
			a.name.localeCompare(b.name),
	);
}
