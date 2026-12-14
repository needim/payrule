import "@fontsource-variable/inter/opsz.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@ui-sdk/core/web.css";
// The look is the docs': their palette, marks and control styles, then this app's layout.
import "../../docs/src/styles.css";
import "./demo.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { localToday } from "./dates.ts";
import { makeEngine } from "./model.ts";
import { initialState } from "./store.ts";
import { dataset, datasetOf } from "./worst.ts";

const today = localToday(new Date());
// Development only: `?data=worst` runs the app on test data (see `worst.ts`).
const test = import.meta.env.DEV ? datasetOf(location.search) : "demo";
const entries = import.meta.env.DEV
	? dataset(test, makeEngine(true), today)
	: null;

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		<StrictMode>
			<App
				today={today}
				{...(entries && {
					fixed: { ...initialState(null, today, navigator.language), entries },
				})}
			/>
		</StrictMode>,
	);
