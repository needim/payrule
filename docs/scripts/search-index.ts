import { createIndex } from "pagefind";

// Give Pagefind the same rendered article in development and in the static build.
// Hidden type annotations would make almost every API name match every page.
export async function searchFiles(pages: ReadonlyMap<string, string>) {
	const { index, errors } = await createIndex({
		excludeSelectors: [".twoslash-popup-container"],
	});
	if (!index) throw new Error(errors.join("\n") || "Cannot start Pagefind");
	try {
		for (const [url, html] of pages) {
			const result = await index.addHTMLFile({
				url,
				content: `<html lang="en"><body>${html}</body></html>`,
			});
			if (result.errors.length) throw new Error(result.errors.join("\n"));
		}
		const result = await index.getFiles();
		if (result.errors.length) throw new Error(result.errors.join("\n"));
		return new Map(result.files.map((file) => [file.path, file.content]));
	} finally {
		await index.deleteIndex();
	}
}
