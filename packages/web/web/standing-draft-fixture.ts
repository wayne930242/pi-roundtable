import type { StandingView } from "../src/api-types.ts";

export function draftOverview(document: string): StandingView {
	return {
		settings: {
			id: "approved",
			taskId: "entry",
			version: 2,
			taskVersion: 3,
			assignmentVersion: 3,
			source: null,
			document,
			assignee: "scribe",
			timeZone: "Asia/Taipei",
			schedules: [],
		},
		schedules: [],
		nextRun: null,
	};
}
