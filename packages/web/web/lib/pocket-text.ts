export interface Block {
	kind: "text" | "check";
	from: number;
	to: number;
}
export type PreviewRow =
	| { kind: "text"; text: string }
	| { kind: "check"; text: string; done: boolean }
	| { kind: "block" };
export const blocksOf = (
	_body: string,
	_cuts?: ReadonlySet<number>,
): Block[] => [];
export const retype = (raw: string, _value: string): string => raw;
export const previewRows = (
	_body: string,
): { rows: PreviewRow[]; left: number } => ({ rows: [], left: 0 });
