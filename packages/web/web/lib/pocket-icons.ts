import { addIcons } from "../components/icons.tsx";
import "./layout-icons.ts";

// The icons the notebook draws beside the shared ones. They load with the shell that shows it.
const PATHS = {
	prohibited: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0zM5.65 5.65l12.7 12.7",
	uncertain:
		"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0zM9 9a3 3 0 1 1 4.8 2.4Q12 12.5 12 14M12 17v.01",
	sending: "M21 12a9 9 0 1 1-9-9",
	invite:
		"M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM3 21a7 7 0 0 1 13-3.500M19 14v6M16 17h6",
	paper: "M5 4h14v11l-5 5H5zM14 20v-5h5",
	"side-panel": "M4 5h16v14H4zM14 5v14",
	ticked: "M5 5h14v14H5zM8.500 12.200l2.500 2.500 4.500-5.200",
} as const;

export type PocketIconName = keyof typeof PATHS;

addIcons(PATHS);
