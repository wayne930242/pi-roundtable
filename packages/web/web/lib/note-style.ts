// The styles of an internal note in an agent room, and of a message between agents. They load
// with the first such row shown, as a constructed stylesheet, so the page's own stylesheet (which
// every visit downloads before it draws) stays as small as before notes.

const NOTE_CSS = `
/* A note is the room's people talking among themselves: a plain, dashed card, never the accent bubble of a message to the agent. */
.message[data-note] .bubble,
.message[data-note][data-mine] .bubble {
	border: 1px dashed var(--control-border);
	background: var(--surface-3);
	color: var(--text);
	box-shadow: none;
}

.message[data-note][data-mine] .bubble a,
.message[data-note][data-mine] .bubble code {
	color: var(--accent);
}

.message[data-note][data-mine] .prose code,
.message[data-note][data-mine] .prose blockquote {
	background: var(--surface);
}

.message[data-note][data-mine] .code-block pre {
	background: var(--surface);
	border-color: var(--border);
}

.message[data-note][data-mine] .file-chip {
	color: var(--text);
}

.note-chip {
	padding: 0 var(--space-2);
	border-radius: var(--radius-full);
	background: var(--surface-3);
	color: var(--muted);
	font-size: var(--text-xs);
	font-weight: var(--weight-medium);
}

/* A message between agents: one quiet line in the room's flow that opens to the whole text. */
.line.intercom {
	justify-content: flex-start;
}

.intercom-card {
	max-width: 100%;
	min-width: 0;
	padding: var(--space-1) var(--space-3);
	border: 1px solid var(--border);
	border-radius: var(--radius);
	background: var(--surface-2);
}

.intercom-card > summary,
div.intercom-card {
	display: flex;
	gap: var(--space-2);
	min-width: 0;
	list-style: none;
}

.intercom-card > summary {
	cursor: pointer;
}

.intercom-card > summary::-webkit-details-marker {
	display: none;
}

.intercom-card > summary::after {
	content: "▸";
	margin-left: auto;
}

.intercom-card[open] > summary::after {
	content: "▾";
}

.intercom-card > summary:hover {
	color: var(--text);
}

.intercom-heading {
	flex: none;
	font-weight: var(--weight-medium);
}

.line[data-intercom="failed"] .intercom-heading {
	color: var(--danger);
}

.intercom-summary {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.job-card {
	box-sizing: border-box;
	width: min(calc(100% - 40px), 432px);
	min-width: 0;
	margin-inline-start: 40px;
	padding-inline: 13px;
	border-radius: 14px;
	background: var(--surface);
	color: var(--text);
}
.job-card > summary, div.job-card {
	display: grid;
	grid-template-columns: auto minmax(0, 1fr) auto auto;
	align-items: center;
	gap: 2px 10px;
	min-height: var(--touch);
	padding-block: 9px;
	list-style: none;
	overflow-wrap: anywhere;
}
.job-card > summary { cursor: pointer; }
.job-card strong { font-size: .9375rem; font-weight: 600; }
.job-card > summary::-webkit-details-marker { display: none; }
.job-card > summary::after {
	content: "";
	grid-area: 1 / 4 / 3 / 5;
	align-self: center;
	translate: 0 -3px;
	width: 7px;
	height: 7px;
	border: solid var(--muted);
	border-width: 0 2px 2px 0;
	transform: rotate(45deg);
}
.job-card[open] > summary::after { transform: rotate(225deg); }
.job-tool {
	display: grid;
	grid-row: 1 / 3;
	place-items: center;
	width: 30px;
	height: 30px;
	border-radius: 8px;
	color: var(--on-accent);
	background: var(--accent);
}
.job-state { display: flex; align-items: center; gap: 5px; font-size: var(--text-sm); }
.job-state svg { color: var(--success); }
[data-intercom="failed"] .job-state, [data-intercom="failed"] .job-state svg { color: var(--danger); }
.job-state i {
	width: 14px;
	height: 14px;
	border: 2px solid var(--accent);
	border-right-color: transparent;
	border-radius: 50%;
}
@media (prefers-reduced-motion: no-preference) {
	.job-state i { animation: spin .8s linear infinite; }
}
.job-card .intercom-summary { grid-column: 2 / 4; color: var(--muted); font-size: var(--text-xs); }
.job-card .intercom-body { white-space: pre-wrap; overflow-wrap: anywhere; padding-bottom: 12px; }

.intercom-body {
	margin-top: var(--space-2);
	color: var(--text);
	font-size: var(--text-sm);
}
`;

let installed = false;

/** Adds the note styles to the page, once. */
export function installNoteStyle(): void {
	if (installed || typeof document === "undefined") return;
	installed = true;
	if (
		typeof CSSStyleSheet !== "undefined" &&
		"adoptedStyleSheets" in Document.prototype
	) {
		try {
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(NOTE_CSS);
			document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
			return;
		} catch {
			// A browser that cannot adopt a sheet takes a style element.
		}
	}
	const style = document.createElement("style");
	style.textContent = NOTE_CSS;
	document.head.append(style);
}
