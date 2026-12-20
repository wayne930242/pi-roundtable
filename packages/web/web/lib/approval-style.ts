import { installStyle } from "./lazy-style.ts";

export function installApprovalStyle() {
	installStyle(
		"exact-approval",
		`
[data-approval-slot] { overflow-anchor: none; }
.exact-approval {
 border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
 overflow-wrap: anywhere;
 padding: clamp(var(--space-4), 3vw, 1.375rem);
}
.exact-approval .prompt-head { color: var(--accent-ink); }
.exact-approval time, .approval-source small {
 color: var(--muted); font-size: var(--text-xs); font-weight: var(--weight-medium);
}
.exact-approval time {
 display: inline-flex; align-items: center; gap: var(--space-1); margin-inline-start: auto;
}
.exact-approval .approval-title { font-size: var(--text-lg); }
.exact-approval footer, .approval-source {
 display: flex; align-items: center; gap: var(--space-3);
}
.exact-approval footer {
 background: linear-gradient(var(--border),var(--border)) top / 100% 1px no-repeat;
 padding-top: var(--space-4); margin-top: var(--space-1); flex-wrap: wrap;
}
.approval-source { font-size: var(--text-sm); flex: 1 1 13rem; }
.approval-source small { display: block; }
.exact-approval .actions { margin-inline-start: auto; justify-content: flex-end; flex-wrap: wrap; }
.exact-approval .actions:empty { display: none; }
.exact-approval .actions button { min-height: var(--touch); min-width: 5rem; white-space: normal; }
@media (max-width: 719px) {
 .approval-source { flex-basis: 100%; }
 .exact-approval .actions { margin-top: var(--space-1); }
}
`,
	);
}
