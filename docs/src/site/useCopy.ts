import { useEffect, useState } from "react";

export function useCopy() {
	const [feedback, setFeedback] = useState<{
		label: "Copied" | "Copy failed";
	}>();
	useEffect(() => {
		if (!feedback) return;
		const timer = window.setTimeout(() => setFeedback(undefined), 1500);
		return () => window.clearTimeout(timer);
	}, [feedback]);
	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			setFeedback({ label: "Copied" });
		} catch {
			// The browser can deny writes, e.g. on an insecure preview origin.
			setFeedback({ label: "Copy failed" });
		}
	}
	return { copy, copied: feedback?.label === "Copied", label: feedback?.label };
}
