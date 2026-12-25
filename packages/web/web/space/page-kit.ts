import type { ComponentType } from "react";
import { useSpaces } from "../lib/space-live.ts";
import type { Talks } from "./builder/talks.ts";
import { Correction } from "./correction.ts";
import { ButtonPart } from "./parts/button.tsx";
import { RecordSheet } from "./parts/record-sheet.tsx";
import type { PartView } from "./parts/registry.tsx";
import { SchedulePart } from "./parts/schedule.tsx";
import { ask, Presses, shownBy } from "./press.ts";

/** The two builds supply different controls. Only the console links the owner's actions. */
export interface PageKit {
	Button: ComponentType<PartView<"Button">>;
	Schedule: ComponentType<PartView<"Schedule">>;
	useTalks(): Talks | undefined;
	owner?: {
		Correction: typeof Correction;
		RecordSheet: typeof RecordSheet;
		Presses: typeof Presses;
		shownBy: typeof shownBy;
		ask: typeof ask;
	};
}
export const kit: PageKit = {
	Button: ButtonPart,
	Schedule: SchedulePart,
	useTalks: () => useSpaces()?.talks,
	owner: { Correction, RecordSheet, Presses, shownBy, ask },
};
