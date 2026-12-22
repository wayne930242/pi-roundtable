import type { PocketNote } from "../../src/api-types.ts";

export type Words = Pick<PocketNote, "title" | "body" | "color" | "pinned">;
export interface Paper extends Words {
	id: string;
	state: "saved" | "saving" | "unsent" | "refused" | "clash";
	kept: boolean;
	tasks: PocketNote["tasks"];
	theirs?: PocketNote;
}
export interface View {
	archived?: boolean;
	q?: string;
}
export class PocketBook {
	constructor(_options: {
		owner: string;
		storage?: Storage;
		quiet?: number;
		retry?: number;
	}) {}
	papers(_view?: View): Paper[] {
		return [];
	}
	paper(_id: string): Paper | undefined {
		return undefined;
	}
	add(_body: string): string {
		return "";
	}
	edit(_id: string, _words: Partial<Words>): void {}
	archive(_id: string): void {}
	restore(_id: string): void {}
	hold(_id: string): void {}
	release(_id: string): void {}
	choose(_id: string, _which: "mine" | "theirs" | "both"): void {}
	flush(_id?: string): void {}
	wake(): void {}
	close(): void {}
	more(_view?: View): boolean {
		return false;
	}
	async load(_view?: View & { next?: boolean }): Promise<void> {}
	async refresh(_ids?: readonly string[]): Promise<void> {}
}
