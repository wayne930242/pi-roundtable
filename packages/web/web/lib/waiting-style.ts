import { installStyle } from "./lazy-style.ts";

export function installWaitingStyle() {
	installStyle(
		"waiting-dialog",
		`
dialog.sheet:has(.waiting-content) {
 width: min(34.375rem, calc(100vw - 2rem)); max-width: none;
 margin: auto; border-radius: var(--radius-lg);
 border: 1px solid color-mix(in srgb, var(--accent) 44%, var(--border));
 background: linear-gradient(var(--accent-soft), transparent 10rem), var(--raised);
}
@media (min-width: 1024px) {
 body:has(.split-list + .split-detail .room) dialog.sheet:has(.waiting-content) {
  inset-inline-start: min(22rem, calc(100vw - 37rem));
 }
}
dialog.sheet:has(.approval-dialog [data-ended]) { border-color: var(--border-strong); }
dialog.sheet:has(.waiting-content) .sheet-grab { display: none; }
dialog.sheet:has(.waiting-content) .sheet-head {
 margin-inline: var(--space-4); padding: var(--space-2) 0; border: none;
 background: linear-gradient(var(--border),var(--border)) bottom / 100% 1px no-repeat;
}
dialog.sheet:has(.waiting-content) .sheet-body { padding: var(--space-4); }
.waiting-heading, .sheet-close, .approval-next, .approval-next button {
 display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-sm);
}
.waiting-heading { color: var(--accent-ink); white-space: normal; overflow-wrap: anywhere; }
.waiting-heading svg { background: var(--accent-soft); border-radius: var(--radius); padding: 6px; width: 30px; height: 30px; flex: none; }
.waiting-heading[data-approved] { color: var(--success); }
.waiting-heading[data-approved] svg { background: var(--success-soft); }
.sheet-close, .approval-next button {
 color: var(--muted); background: transparent; border: none; padding-inline: var(--space-2);
 min-height: var(--touch); white-space: normal; overflow-wrap: anywhere;
}
.waiting-content, .approval-dialog { min-width: 0; overflow-wrap: anywhere; }
.approval-dialog, .approval-dialog .exact-approval, .approval-dialog .exact-approval footer {
 display: flex; flex-direction: column; align-items: stretch; gap: var(--space-3);
 background: none; border: none; box-shadow: none; margin: 0; padding: 0;
}
.approval-dialog .exact-approval .approval-source { flex: none; order: 1; }
.approval-dialog .prompt-head > :not(time) { display: none; }
.approval-dialog .prompt-head { order: 2; }
.approval-dialog .prompt-head:not(:has(time)) { display: none; }
.approval-dialog .prompt-head time { margin-inline-start: 0; }
.approval-dialog .exact-approval footer { display: contents; }
.approval-dialog .exact-approval .actions { order: 4; margin: 0; }
.approval-dialog .exact-approval .actions button { overflow-wrap: anywhere; max-width: 100%; }
.approval-dialog .exact-approval > .hint { order: 3; margin: 0; }
.approval-dialog[data-approved] .exact-approval > .hint { background: var(--success-soft); border-radius: var(--radius); padding: var(--space-3); }
.approval-dialog .close-hint { order: 3; margin: 0; font-size: var(--text-xs); }
.approval-next { flex-wrap: wrap; justify-content: space-between; padding-top: var(--space-2);
 background: linear-gradient(var(--border),var(--border)) top / 100% 1px no-repeat;
 color: var(--muted); font-size: var(--text-xs); }
.approval-next button { margin-inline-start: auto; color: var(--accent-ink); min-width: 0; max-width: 100%; }
.sheet-close:hover:not(:disabled),
.sheet-close:active:not(:disabled),
.sheet-close:focus-visible,
.approval-next button:hover:not(:disabled),
.approval-next button:active:not(:disabled),
.approval-next button:focus-visible { background: var(--accent-soft); }
.approval-next button svg { flex: none; }
.waiting-action, .approval-next button span {
 min-width: 0; max-width: 100%; overflow-wrap: anywhere; overflow: hidden;
 display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
}
.waiting-list { list-style: none; padding: 0; margin: 0; }
.waiting-list button { display: grid; width: 100%; justify-items: start; justify-content: stretch;
 text-align: start; color: inherit; background: transparent; border: none; white-space: normal; overflow-wrap: anywhere; }
.task-waiting { align-self: center; flex: none; max-width: 100%; border-radius: var(--radius-full); }
`,
	);
}
