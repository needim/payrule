import "@fontsource-variable/inter/opsz.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@ui-sdk/core/web.css";
import "@shikijs/twoslash/style-rich.css";
import "./styles.css";
import "./site/site.css";
import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { normalize } from "./site/router";
import { Root } from "./site/Root";
import { placeTwoslashPopups } from "./site/twoslash";

placeTwoslashPopups();

const root = document.getElementById("root");
if (root) {
	const app = (
		<StrictMode>
			<Root path={normalize(window.location.pathname)} />
		</StrictMode>
	);
	// Prerendered pages arrive as HTML and are taken over; the dev server and the
	// playground (rendered in the browser only) start empty.
	if (root.firstElementChild) hydrateRoot(root, app);
	else createRoot(root).render(app);
}
