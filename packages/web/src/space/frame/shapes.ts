/**
 * The few shapes of `space/types.ts` a frame speaks of, letter for letter. That file is not on
 * this branch yet; once it is, this one only re-exports them.
 */
export type Id = string;
export type Literal = string | number | boolean;
export type Vals = Record<Id, Literal>;

export interface QueryRow {
	id: string;
	kind: Id | null;
	at: string;
	when: string;
	text: string;
	value: number | null;
	vals: Vals;
	flag?: true;
	by?: string;
	version: number | null;
}

export interface QueryAnswer {
	name: string;
	unit?: string;
	as?: "plain" | "minutes";
	value: number | null;
	text: string;
	at: string | null;
	when: string;
	rows: QueryRow[];
}
