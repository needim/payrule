import { it } from "vite-plus/test";
import wageso from "./wageso.tear";

it("keeps the June raise when the form moves payday earlier, even after undo and reload", () =>
	wageso.replay([
		{ op: "raise", amount: 200 },
		{ op: "firstBusinessDay" },
		{ op: "pay", date: "2026-06-01" },
		{ op: "move", date: "2026-06-01", days: 31 },
		{ op: "cancel", date: "2026-06-01" },
		{ op: "undo" },
		{ op: "reload" },
	]));
