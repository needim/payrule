import { it } from "vite-plus/test";
import playground from "./playground.tear";

it("resets the shift on the 25th, then undoes and branches to the 5th in a shared story", () =>
	playground.replay([
		{ op: "shift", days: 5, amount: 200 },
		{ op: "schedule", day: 25, grace: 2 },
		{ op: "share" },
		{ op: "undo" },
		{ op: "redo" },
		{ op: "undo" },
		{ op: "schedule", day: 5, grace: 2 },
		{ op: "share" },
	]));
