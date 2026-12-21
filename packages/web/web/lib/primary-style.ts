import { installStyle } from "./lazy-style.ts";

/** The coordinator chat uses the host's scheme and look, not a second set of theme colours. */
export function installPrimaryStyle() {
	installStyle(
		"primary-chat",
		`
.room[data-primary] {
	background: radial-gradient(60rem 36rem at 12% -8%, color-mix(in srgb, var(--border) 32%, transparent), transparent 70%), var(--bg);
}
[data-primary] .room-head {
	gap: var(--space-2);
	padding: calc(6px + var(--safe-top)) var(--space-3) 6px;
	background: transparent;
	box-shadow: none;
}
[data-primary] .room-head::before, [data-primary] .room-head::after, [data-primary] .room-status { display: none; }
[data-primary] .room-head .icon-button { color: var(--text); }
.task-board-link, [data-primary] .to-end {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--space-2);
	min-height: var(--touch);
	padding: 0 var(--space-4);
	color: var(--text);
	background: var(--surface);
	font-size: var(--text-base);
	border: 1px solid var(--border);
	border-radius: var(--radius-full);
	text-decoration: none;
}
.primary-menu { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-1); margin-bottom: var(--space-3); }
.primary-menu .menu-item { overflow-wrap: anywhere; color: var(--text); }
.work-menu .menu-item { display: flex; gap: var(--space-3); align-items:center; justify-content:start; min-height:var(--touch); padding:var(--space-2); color:var(--text); font-size:var(--text-base); cursor:pointer; }
.work-menu summary { list-style:none; }
.work-menu details > :not(summary) { padding-inline-start:var(--space-4); }
.work-menu details:last-child { background:linear-gradient(var(--border),var(--border)) top / 100% 1px no-repeat; padding-top:var(--space-2); margin-top:var(--space-2); }
@media (min-width:720px) {
 dialog.sheet.features:has(.work-menu) { inset:calc(3.625rem + var(--safe-top)) 2rem auto auto; margin:0; width:min(20rem,90vw); max-height:calc(100dvh - 5rem); }
 dialog.sheet:has(.work-menu) .sheet-head { display:none; }
}
[data-primary] .room-content, [data-primary] .composer { max-width: 47rem; padding-inline: var(--space-4); }
[data-primary] .room-content { justify-content: flex-start; padding-top: var(--space-3); }
[data-primary] .day { display: flex; align-items: center; gap: var(--space-3); margin: var(--space-2) 0; }
[data-primary] .day::before, [data-primary] .day::after { content: ''; flex: 1; height: 1px; background: var(--border); }
[data-primary] .day span { background: none; border: 0; padding: 0; color: var(--muted); }
[data-primary] .message[data-header] { margin-top: var(--space-5); }
[data-primary] .day + .message { margin-top: 0; }
[data-primary] .message-meta { padding: 0; }
[data-primary] .message-meta strong { color: var(--muted); font-weight: var(--weight-medium); font-size: var(--text-xs); }
[data-primary] .message-meta time { margin-inline-start: auto; }
[data-primary] .message:not(:hover, :focus-within) .message-meta time { opacity: 0; }
[data-primary] .message:not([data-mine]) .bubble { padding: 0; box-shadow: none; background: none; border: none; }
[data-primary] .message[data-mine] .message-avatar, [data-primary] .message[data-mine] .message-meta:not(.pending-actions) { display: none; }
[data-primary] .message[data-mine]:not([data-pending="failed"]) .bubble {
	padding: 10px 14px;
	background: var(--surface-2);
	border-radius: var(--radius-lg);
	color: var(--text);
	box-shadow: none;
}
[data-primary] .message[data-mine] .message-main { max-width: min(40rem, 78%); }
[data-primary] .composer-row { border-radius: 1.75rem; box-shadow: none; }
[data-primary] .to-end {
	position: static;
	align-self: center;
	flex: none;
	background: var(--surface-2);
	color: var(--accent-ink);
	border-color: var(--border-strong);
	margin: var(--space-2) 0;
}
.task-status {
	margin: var(--space-2) 0 var(--space-2) 40px;
	max-width: 28.75rem;
	overflow-anchor: none;
}
.task-status > a {
	display: flex;
	align-items: center;
	gap: var(--space-3);
	min-height: 4rem;
	padding: 9px var(--space-3);
	border-radius: 14px;
	border: 1px solid var(--border);
	background: var(--surface);
	color: var(--muted);
	text-decoration: none;
	font-size: var(--text-sm);
}
.task-status:is([data-status="waiting"], [data-status="blocked"]) > a {
	border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
	background: var(--gold-wash, var(--accent-soft));
}
.task-status > a:hover, .task-board-link:hover { border-color: var(--accent); text-decoration: none; }
.task-copy { flex: 1; min-width: 0; }
.task-status .task-heading { display: flex; align-items: baseline; gap: var(--space-2); justify-content: space-between; }
.task-heading time { white-space: nowrap; font-size: var(--text-xs); }
.task-title, .task-status .task-detail { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-title strong { color: var(--text); font-size: var(--text-base); }
[data-connector-request] {
	--form-ink: light-dark(#274779, #c4d6ff);
	--form-edge: light-dark(#57709a, #84a1cd);
	display: grid;
	gap: 14px;
	margin-block: 10px;
	padding: 16px 22px;
	border: 1px solid light-dark(#a1b4ce, #485f88);
	border-radius: 16px;
	background: linear-gradient(light-dark(#edf3ff, #202e4c), var(--surface));
	color: var(--text);
	font-size: 15px;
	overflow-wrap: anywhere;
	overflow-anchor: none;
}
[data-connector-request] :is(.request-heading, .request-context, .request-footer, time, a) {
	display: flex;
	align-items: center;
	gap: 8px;
}
[data-connector-request] > div { flex-wrap: wrap; gap: 10px; }
[data-connector-request] svg { flex: none; }
[data-connector-request] .request-heading svg {
	box-sizing: content-box;
	padding: 6px;
	border-radius: 9px;
	background: light-dark(#dce8fc, #2b3d61);
	color: var(--form-ink);
}
[data-connector-request] strong { flex: 1; min-width: 6em; font-size: 17px; }
[data-connector-request] .request-heading span { margin-inline-start: auto; color: var(--form-ink); font-size: 13px; }
[data-connector-request] .request-context { gap: 4px 1em; }
[data-connector-request] .request-footer { margin-top: 8px; }
[data-connector-request] time { color: var(--muted); font-size: 13px; }
[data-connector-request] a {
	margin-inline-start: auto;
	justify-content: center;
	min-height: 44px;
	min-width: min(134px, 100%);
	padding: 6px 14px;
	border: 1px solid var(--form-edge);
	border-radius: 10px;
	background: light-dark(#e1ecff, #213251);
	color: var(--form-ink);
	font-weight: 600;
	text-decoration: none;
}
[data-connector-request] a:hover { border-color: currentColor; text-decoration: underline; }
[data-connector-request] a:focus-visible { outline: 2px solid var(--form-ink); outline-offset: 3px; }
@media (max-width: 719px) {
	[data-connector-request] { margin-block: 7px; padding: 16px; }
	[data-connector-request] .request-footer { margin-top: 0; row-gap: 18px; }
	[data-connector-request] time { flex-basis: 100%; }
}
.task-status .task-state { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--accent-ink); vertical-align: bottom; }
.task-status[data-status="done"] .task-state { color: var(--success); }
.task-status[data-status="blocked"] .task-state { color: var(--danger); }
@media (max-width: 719px) {
	.task-status { margin-inline-start: 36px; }
	.task-status > a > svg { display: none; }
	[data-primary] .message-avatar { width: 28px; }
	[data-primary] .message-avatar .av-host { max-width: 28px; max-height: 28px; }
	[data-primary] .composer { padding: var(--space-2) var(--space-3) calc(10px + var(--safe-bottom)); }
}
@media (min-width: 720px) {
	[data-primary] .room-head { padding: calc(14px + var(--safe-top)) 2rem 14px; gap: var(--space-3); }
	[data-primary] .room-head .icon-button, .task-board-link { background: var(--surface); border: 1px solid var(--border); min-height: 36px; height: 36px; }
	[data-primary] .room-head .icon-button { min-width: 36px; width: 36px; border-radius: var(--radius-full); }
	.task-board-link { min-width: 8.25rem; }
	[data-primary] .composer { padding-bottom: calc(clamp(12px, 5vh, 44px) + var(--safe-bottom)); }
	[data-primary] .message { gap: var(--space-3); }
	.task-status { margin-inline-start: 44px; }
}
`,
	);
}
