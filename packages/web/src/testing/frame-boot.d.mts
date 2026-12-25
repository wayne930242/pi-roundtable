import type { FrameCode } from "../space/frame/document.ts";

export type Shape = Record<string, unknown>;
type Type = new (name?: string, own?: Shape) => Shape;
export interface BootWorld {
	state: {
		at: number;
		focused: boolean;
		said: [text: string, vouched: boolean][];
		opened: object[];
		measure?: () => void;
	};
	fire(type: string, more?: Shape): Shape;
	window: Shape;
	document: Shape;
	location: { href: string };
	button: Shape;
	HTMLElement: Type;
	HTMLInputElement: Type;
	KeyboardEvent: Type;
	PointerEvent: Type;
	said(): Shape[];
	hands(): string[];
	start(): Promise<void>;
	tell(message: Shape): Promise<void>;
}
export declare const ROOT_OPTIONS: readonly string[];
export declare function bootWorld(code: FrameCode): BootWorld;
