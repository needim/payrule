// Keys as small tiles, after shadcn's Kbd: one tile per key, the modifier drawn as the ⌘ glyph
// on Apple platforms and spelled "Ctrl" elsewhere. Prerendered HTML can't know the platform,
// so it shows ⌘ and the browser corrects it after hydration.
import { Command } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

export function Kbd({ children }: { children: ReactNode }) {
	return <kbd className="kbd">{children}</kbd>;
}

export function KbdGroup({ children }: { children: ReactNode }) {
	return (
		<span className="kbd-group" aria-hidden="true">
			{children}
		</span>
	);
}

function useApple(): boolean {
	const [apple, setApple] = useState(true);
	useEffect(() => {
		setApple(
			/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent),
		);
	}, []);
	return apple;
}

/** ⌘ on Apple platforms, Ctrl elsewhere: the key `mod` means in a shortcut. */
export function ModKey() {
	return <Kbd>{useApple() ? <Command /> : "Ctrl"}</Kbd>;
}
