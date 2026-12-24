import { addIcons } from "../components/icons.tsx";

// The icons the Spaces draw beside the shared ones. They load with the shell that shows the place.
const PATHS = {
	space: "M4 20V9.500L12 4l8 5.500V20ZM4 12h16M12 12v8",
	people:
		"M9 11a3.200 3.200 0 1 0 0-6.400A3.200 3.200 0 0 0 9 11ZM3.500 19c.4-3.200 2.600-5 5.500-5s5.100 1.800 5.500 5M15.500 5a3 3 0 0 1 0 5.800M17 14.300c2 .600 3.200 2.300 3.500 4.700",
	tool: "M14.500 4.500l5 5M12.500 6.500l5 5L8 21H3v-5zM16.500 2.500l5 5",
	warning: "M12 4l9 16H3zM12 10v4M12 17h.01",
} as const;

export type SpaceIconName = keyof typeof PATHS;

addIcons(PATHS);
