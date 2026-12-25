import type { Cloth, ScheduleAct } from "../api-types.ts";
import type { FrameDocument } from "../frame/document.ts";
import type { Id, Literal, SourceInfo, SpaceDef, Vals } from "../types.ts";

/**
 * What the host, the runner in the sealed browser and the page it opens there say to each other. A
 * job holds a definition, code and nothing of anybody: every record in the check is invented.
 */

export const STEP_KEYS = [
	"Enter",
	"Tab",
	"Escape",
	"ArrowLeft",
	"ArrowRight",
	"ArrowUp",
	"ArrowDown",
] as const;
export type StepKey = (typeof STEP_KEYS)[number];

/** A control as a reader of the screen names it. */
export interface Target {
	role: string;
	name: string;
}
/** One step of a test that the Builder wrote: data, done from outside of the part. */
export type CheckStep =
	| { press: Target }
	| { type: string; into: Target }
	| { key: StepKey }
	| { see: string }
	| { gone: string }
	| { recorded: { do: "add" | "change"; kind: Id; vals: Vals } };

/** What the page is told: it draws the Space as the real one does, with invented records. */
export interface CheckSpace {
	id: string;
	name: string;
	cloth: Cloth;
	def: SpaceDef;
	/** The page that is opened. */
	page: Id;
	sources: Readonly<Record<Id, SourceInfo>>;
	/** The language of the host's page, and the look it has. */
	locale?: string;
	look?: string;
}
export interface CheckJob {
	space: CheckSpace;
	/** The custom parts on the page that are tried, each with its test. */
	parts: { el: Id; steps: CheckStep[] }[];
	/**
	 * Custom parts on the page that are live and stay as they are. The plan has no share in what they
	 * do: what goes wrong in one is no finding, and cuts nothing of the check short.
	 */
	beside: Id[];
	/** The document of every custom part on the page, by the hash of its code. */
	frames: Record<string, FrameDocument>;
	/** What the page itself is served with. */
	headers: Record<string, string>;
	/** More arguments for the browser, for a test of the check itself. */
	args?: string[];
	/** How long the runner may take before it tells what it has. */
	budgetMs: number;
}

/** What reached the page's one receiver, which stands where the server is elsewhere. */
export type CheckAct =
	| { do: "add"; kind: Id; vals: Vals }
	| { do: "change"; kind: Id; vals: Record<Id, Literal | null> }
	| { do: "remove" | "restore"; kind: Id }
	| { do: "press"; el: Id; act?: ScheduleAct };

export const CHECKS = [
	/** The part did not open, or the page closed it. */
	"opens",
	/** Its code threw, or left a promise that failed. */
	"error",
	/** It asked for something outside of itself. */
	"reaches_out",
	/** Something is wider than its place. */
	"overflow",
	"text_cut",
	"text_overlap",
	"too_small",
	"no_name",
	/** Tab does not come to a control, or not out of the part. */
	"tab",
	/** A step of its test, or a press of one of the page's own controls, did not do what it should. */
	"step",
	/** The page took too long. */
	"slow",
] as const;
export type CheckName = (typeof CHECKS)[number];

export interface CheckFailure {
	check: CheckName;
	page: Id;
	/** The element it is about; none where it is the page as a whole. */
	part?: Id;
	width: number;
	look: "day" | "night";
	data: "sample" | "empty";
	/** What happened. It can hold words that the code of the part wrote. */
	said: string;
	/** The line of the script as it was written. */
	line?: number;
}
export interface CheckReport {
	failures: CheckFailure[];
	/** A PNG of the first failure, as base64. */
	picture?: string;
	/** How often the page was opened, and how long all of it took. */
	loads: number;
	ms: number;
}
/** The runner's answer. `broken`: nothing was tried, and no part has a share in that. */
export type CheckAnswer = CheckReport | { broken: string };

/** What a report may hold. Beyond this it is cut. */
export const REPORT = {
	failures: 10,
	said: 300,
	/** The picture as base64. */
	picture: 1_400_000,
} as const;

/** What the page of the check tells the runner, and does for it. The runner alone calls it. */
export interface CheckPage {
	/** What is not ready yet, in a word; empty once the page stands with every part on it. */
	waiting(): string;
	/** Whatever went wrong so far, since the page was opened. */
	faults(): PageFault[];
	/** This browser was found to hold no frame, so no part was tried. */
	shut(): boolean;
	/** All that was recorded, in its order, and what was refused. */
	acts(): CheckAct[];
	refused(): string[];
	/** The page's own controls that are to be pressed. */
	controls(): PageControl[];
	/** Makes one ready, and tells where its middle is. */
	place(control: number): Point | undefined;
	/** What pressing it should have done and has not; empty when it has. */
	missing(control: number, before: number): string;
	/** Where the frame of a part stands, after a scroll that brings `y` of it into view. */
	bring(el: Id, y: number): Point | undefined;
	/** The middle of the heading above a part. */
	heading(el: Id): Point | undefined;
	/** The middle of the button that says yes to a change, once a change is asked. */
	yes(): Point | undefined;
	/** How long nothing has moved a part on the page. */
	stillMs(): number;
	/** Whether the focus is in the frame of this part. */
	inside(el: Id): boolean;
	overflows(): number;
}
export type Point = [x: number, y: number];
export interface PageFault {
	check: CheckName;
	part?: Id;
	said: string;
	line?: number;
}
export interface PageControl {
	el: Id;
	/** What it is, for the words of a failure. */
	name: string;
}
