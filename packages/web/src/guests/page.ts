import { createHash } from "node:crypto";
import { escapeHtml } from "../http.ts";
import { entryWords as w } from "../i18n/zh-tw-guests.ts";
import { PAGE_HEADERS } from "../page-headers.ts";

export type EntryState = "sign" | "restart" | "app" | "refused" | "away";
export const inApp = (ua: string) =>
	/(?:\bLine\/|FBAN\/|FBAV\/|Instagram\b|MicroMessenger\/|; wv\)|GSA\/|TikTok\/)/i.test(
		ua,
	);
const STYLE = `*{box-sizing:border-box;margin:0}body{--paper:#f3f4f7;--ink:#1c2338;--muted:#4c566e;--surface:#fff;--shade:#1b254054;--gold:#755104;--on-gold:#fff;--serif:"Iowan Old Style","Songti TC","Noto Serif TC",serif;background:var(--paper);color:var(--ink);font:15px/1.55 -apple-system,"PingFang TC","Noto Sans TC",sans-serif;min-height:100vh;display:grid}
main{margin:auto;display:flex;align-items:center;gap:56px;padding:40px 32px 72px;max-width:760px;width:100%;justify-content:center}
.book{position:relative;flex:none;width:196px;aspect-ratio:4/5;border-radius:4px 9px 9px 4px;background:linear-gradient(90deg,#0004 0 3px,#fff2 3px 4px,transparent 4px 13px,#0003 13px 14px,transparent 14px),#2f4f47;color:#f1ecdc;box-shadow:0 10px 26px var(--shade)}
.book b{position:absolute;left:28px;right:14px;top:18px;font:600 21px/1.25 var(--serif);letter-spacing:.04em;max-height:40%;overflow:hidden;overflow-wrap:anywhere}.book svg{position:absolute;inset:auto 16px 18px 28px;width:calc(100% - 44px);height:46%}
section{min-width:0;width:372px;min-height:236px;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;overflow-wrap:anywhere}h1{font:600 27px/1.35 var(--serif);text-wrap:balance}p{margin-top:10px;line-height:1.7;color:var(--muted);max-width:100%}b,.account{color:var(--ink);font-weight:600}.account{margin-top:8px;font-size:16px}.book b{color:inherit}.foot{font-size:13.5px;margin-top:16px}.site{width:100%;background:var(--surface);border-radius:14px;padding:12px 16px 14px;margin-top:18px;font-size:13.5px}.site b{display:block;font:600 21px/1.4 var(--serif)}
a{display:inline-flex;align-items:center;justify-content:center;min-width:176px;min-height:44px;padding:0 17px;margin-top:22px;border-radius:12px;font-weight:560;text-decoration:none;color:var(--on-gold);background:var(--gold)}a:focus-visible{outline:2px solid var(--gold);outline-offset:2px}.quiet{min-width:0;margin:10px 0 0 -17px;color:var(--muted);background:none}.google{gap:11px;min-height:48px;min-width:0;padding:0 20px;background:#fff;color:#1f1f1f;box-shadow:inset 0 0 0 1px #747775}.google svg{width:19px;height:19px;flex:none}
@media(prefers-color-scheme:dark){body{--paper:#121829;--ink:#eceadf;--muted:#aeb4c7;--surface:#1b2338;--shade:#05081099;--gold:#e8bf5c;--on-gold:#221a06;color-scheme:dark}.google{background:#131314;color:#e3e3e3;box-shadow:inset 0 0 0 1px #8e918f}}
@media(max-width:680px){main{flex-direction:column;align-items:flex-start;gap:30px;padding:40px 28px 48px;margin:0 auto auto}.book{width:148px}.book b{font-size:17px;left:23px;top:14px;letter-spacing:.02em;letter-spacing:.02em}section{width:100%;min-height:0}a:not(.quiet){width:100%}}`;
const hash = createHash("sha256").update(STYLE).digest("base64");
const mark = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;
const button = (label: string) =>
	`<a class="google" href="/login">${mark}${label}</a>`;

/** No script, provider content or incoming query strings on these pages. */
export function guestPage(
	state: EntryState,
	ownerName: string,
	address = "",
	hostname = "",
): Response {
	const owner = escapeHtml(ownerName);
	const host = escapeHtml(hostname);
	const sign = `<h1>${w.sign(owner)}</h1>${state === "restart" ? `<p>${w.restart}</p>` : ""}<p>${w.invited}</p>${button(w.login)}<p class="foot">${w.hint} <b>${host}</b></p>`;
	const pages = {
		sign,
		restart: sign,
		app: `<h1>${w.browser}</h1><p>${w.switch}</p><p class="site">${w.paste}<b>${host}</b></p><a class="quiet" href="/login">${w.here}</a>`,
		// Cloudflare's email decoder cannot run under this page's script policy.
		refused: `<h1>${w.refused}</h1><p class="account"><!--email_off-->${escapeHtml(address)}<!--/email_off--></p><p>${w.retry(owner)}</p>${button(w.another)}`,
		away: `<h1>${w.away}</h1><p>${w.later}</p><a href="/login">${w.again}</a>`,
	};
	return new Response(
		`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${w.book(owner)}</title><link rel="icon" href="/icons/192.png"><style>${STYLE}</style></head><body><main><span class="book" aria-hidden="true"><b>${w.book(owner)}</b><svg viewBox="0 0 120 80" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M24 74V34L60 12l36 22v40ZM24 43h72M60 43v31"/></svg></span><section>${pages[state]}</section></main></body></html>`,
		{
			status:
				state === "refused" || state === "restart"
					? 403
					: state === "away"
						? 503
						: 200,
			headers: {
				"content-type": PAGE_HEADERS["content-type"],
				"content-security-policy": `${PAGE_HEADERS["content-security-policy"]}; script-src 'none'; style-src 'sha256-${hash}'`,
			},
		},
	);
}
