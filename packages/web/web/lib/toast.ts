import { signal } from "./signal.ts";

/** A short notice that fades away by itself. */
export interface Toast {
	id: number;
	text: string;
	full?: string;
	expanded?: boolean;
	tone: "info" | "danger";
	/** A button beside the words: the undo of what the notice reports. */
	action?: { label: string; run(): void };
}

let toasts: readonly Toast[] = [];
let next = 1;
let reminder: number | undefined;
const { emit, use } = signal();
const TOAST_MS = 5200;

/** Shows a notice; with an `action` it carries a button, and pressing it ends the notice. */
export function toast(
	text: string,
	tone: Toast["tone"] = "info",
	action?: Toast["action"],
	until?: AbortSignal,
	full?: string,
): void {
	if (until?.aborted) return;
	const id = next++;
	toasts = [
		...toasts.filter((one) => one.id !== reminder).slice(-2),
		{ id, text, tone, ...(action ? { action } : {}), ...(full && { full }) },
	];
	emit();
	const dismiss = () => {
		until?.removeEventListener("abort", dismiss);
		dismissToast(id);
	};
	until?.addEventListener("abort", dismiss);
	setTimeout(() => {
		if (!toasts.some((one) => one.id === id && one.expanded)) dismiss();
	}, TOAST_MS);
}

/** Temporary press feedback has its own slot, never one of the three notices with an undo. */
export function remind(text: string): void {
	if (toasts.some((one) => one.id === reminder)) return;
	const id = next++;
	reminder = id;
	toasts = [...toasts, { id, text, tone: "info" }];
	emit();
	setTimeout(() => dismissToast(id), TOAST_MS);
}

export function expandToast(id: number): void {
	toasts = toasts.map((one) =>
		one.id === id && one.full
			? { ...one, text: one.full, expanded: true }
			: one,
	);
	emit();
}

export function dismissToast(id: number): void {
	toasts = toasts.filter((one) => one.id !== id);
	emit();
}

export const useToasts = (): readonly Toast[] => use(() => toasts);
