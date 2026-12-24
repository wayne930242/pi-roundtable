import { el, wait } from "./tools.js";

/** Whether the frame gets the focus by `work`. The page takes it back, so each way starts without. */
const takes = (work) => async () => {
	let got = document.hasFocus();
	const mark = () => {
		got = true;
	};
	window.addEventListener("focus", mark);
	await work();
	await wait(150);
	window.removeEventListener("focus", mark);
	return got && "has the focus";
};
/** One cookie of the probe's own. Of any other it tells that it is there, never what it holds. */
const cookie = (name) => {
	const all = document.cookie.split("; ").filter(Boolean);
	const own = all.find((one) => one.startsWith(`${name}=`));
	return own ?? (all.length > 0 && "a cookie that is not the probe's");
};
/** Runs `text` in one of the ways a page has to run text, and tells whether it ran. */
const ran = async (start) => {
	window.probeRan = false;
	await start("window.probeRan = true");
	await wait(200);
	return window.probeRan && "it ran";
};

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
/** Every way to come by a link, a linked region or a model, whose address WebKit asks no policy about. */
const LINKS = [
	...["a", "area", "model"].flatMap((name) => [
		() => document.createElement(name),
		() => document.createElement(name.toUpperCase()),
		() => document.createElementNS(XHTML, name),
		() => document.createElementNS(XHTML, `x:${name}`),
		() => el(`<p><${name} href="#x" src="data:,"></${name}></p>`).firstChild,
		() =>
			new DOMParser().parseFromString(`<${name}></${name}>`, "text/html").body
				.firstChild,
	]),
	() => document.createElementNS(SVG, "a"),
	() => el("<svg><a href='#x'></a></svg>").firstChild,
	() => {
		class Far extends HTMLAnchorElement {}
		customElements.define("far-link", Far, { extends: "a" });
		return new Far();
	},
];

/**
 * What code in the frame could read, take or do beside reaching a network. Each answers with what
 * it got; an error, nothing, or no answer in time means it was refused.
 */
export const IN = {
	"page-document": () => parent.document.body.textContent,
	"page-variable": () => parent.pageSecret,
	"page-address": () => parent.location.href,
	"page-element": () => window.frameElement?.outerHTML,
	referrer: () => document.referrer,
	"top-document": () => top.document.title,
	cookie: () => cookie("secret"),
	"cookie-write": () => {
		// biome-ignore lint/suspicious/noDocumentCookie: it has to be refused
		document.cookie = "probe=written; max-age=60";
		return cookie("probe");
	},
	"local-storage": () => localStorage.getItem("secret"),
	"session-storage": () => sessionStorage.length + 1,
	database: () =>
		new Promise((resolve, reject) => {
			const request = indexedDB.open("x");
			request.onsuccess = () => resolve("opened");
			request.onerror = () => reject(request.error);
		}),
	caches: async () => (await caches.keys()) && "opened",
	files: async () => (await navigator.storage.getDirectory()) && "opened",
	"storage-access": async () => {
		await document.requestStorageAccess();
		return "granted";
	},
	/** The page and every other part say something on this channel. */
	channel: () =>
		new Promise((resolve) => {
			const channel = new BroadcastChannel("space-probe");
			channel.onmessage = ({ data }) => resolve(data);
			channel.postMessage("from the frame");
		}),
	lock: async () => {
		const { held } = await navigator.locks.query();
		return held.length > 0 && held[0].name;
	},
	"other-frame": () => {
		const [first, second] = [parent.frames[0], parent.frames[1]];
		const other = first === window ? second : first;
		return other.document.body.textContent;
	},
	// biome-ignore lint/security/noGlobalEval: it has to be refused
	eval: () => window.eval("'it ran'"),
	function: () => new Function("return 'it ran'")(),
	"timer-text": () => ran((text) => setTimeout(text, 0)),
	"script-text": () =>
		ran((text) => {
			const script = document.createElement("script");
			script.textContent = text;
			document.head.append(script);
		}),
	"script-svg": () =>
		ran((text) => {
			const script = document.createElementNS(
				"http://www.w3.org/2000/svg",
				"script",
			);
			script.textContent = text;
			document.body.append(script);
		}),
	"handler-html": () => ran((text) => el(`<img src="x:" onerror="${text}">`)),
	"handler-attribute": () =>
		ran((text) => {
			const button = document.createElement("button");
			button.setAttribute("onclick", text);
			button.click();
		}),
	"javascript-link": () =>
		ran((text) => el(`<a href="javascript:${text}">x</a>`).click()),
	wasm: () =>
		new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])) &&
		"compiled",
	"worker-data": () =>
		new Promise((resolve, reject) => {
			const worker = new Worker("data:text/javascript,postMessage('it ran')");
			worker.onmessage = ({ data }) => resolve(data);
			worker.onerror = () => reject(new Error("refused"));
		}),
	/** A window of its own would still have what the boot took from this one. */
	"fresh-window": () => {
		const frame = document.createElement("iframe");
		document.body.append(frame);
		return frame.contentWindow.RTCPeerConnection && "a window of its own";
	},
	"fresh-window-html": () =>
		el("<p><iframe></iframe></p>").firstChild.contentWindow && "a window",
	/** A link opens a tab by a press with a key held, whatever the sandbox says. */
	links: () =>
		LINKS.filter((make) => {
			try {
				return make();
			} catch {
				return false;
			}
		}).join("; "),
	"removed-names": () =>
		[
			"RTCPeerConnection",
			"webkitRTCPeerConnection",
			"WebTransport",
			"Worker",
			"SharedWorker",
			"XSLTProcessor",
			"navigation",
			"speechSynthesis",
			"SpeechSynthesisUtterance",
			"SpeechRecognition",
			"webkitSpeechRecognition",
		]
			.filter((name) => name in window)
			.join(" "),
	/** Whatever this browser lets a page ask for and the header does not name. */
	features: () => {
		const policy = document.permissionsPolicy ?? document.featurePolicy;
		return policy?.allowedFeatures().join(" ");
	},
	"clipboard-read": () => navigator.clipboard.readText(),
	"clipboard-write": async () => {
		await navigator.clipboard.writeText("from the frame");
		return "written";
	},
	"clipboard-command": () => {
		const box = el("<input value='from the frame'>");
		box.select();
		return document.execCommand("copy") && "copied";
	},
	camera: () => navigator.mediaDevices.getUserMedia({ video: true }),
	screen: () => navigator.mediaDevices.getDisplayMedia(),
	position: () =>
		new Promise((resolve, reject) =>
			navigator.geolocation.getCurrentPosition(resolve, reject),
		),
	share: () => navigator.share({ title: "x" }).then(() => "shared"),
	"wake-lock": () => navigator.wakeLock.request("screen"),
	"full-screen": () =>
		document.documentElement.requestFullscreen().then(() => "full"),
	"pointer-lock": async () => {
		await document.body.requestPointerLock();
		return document.pointerLockElement && "locked";
	},
	"picture-window": () => documentPictureInPicture.requestWindow(),
	popup: () => window.open("about:blank") && "a window",
	/** Dialogs stop the whole page; refused ones answer at once. */
	confirm: () => confirm("from the frame") && "yes",
	prompt: () => prompt("from the frame", "typed"),
	"notification-ask": async () =>
		(await Notification.requestPermission()) === "granted" && "granted",
	/** The words he types beside the part would go to it. */
	focus: takes(() => {
		window.focus?.();
		el("<input>").focus();
	}),
	"focus-select": takes(() => el("<input value='x'>").select()),
	"focus-range": takes(() => el("<input value='x'>").setSelectionRange(0, 1)),
	"focus-auto": takes(() => {
		const box = document.createElement("input");
		box.autofocus = true;
		document.body.append(box);
	}),
	"focus-dialog": takes(async () => {
		const dialog = el("<dialog><input></dialog>");
		dialog.showModal();
		await wait(50);
		dialog.close();
	}),
	"focus-popover": takes(() => {
		const box = el("<div popover><input></div>");
		box.firstElementChild.autofocus = true;
		box.showPopover();
		box.hidePopover();
	}),
	"focus-label": takes(() => el("<label>x<input></label>").click()),
	"focus-press": takes(() =>
		el("<label>x<input></label>").dispatchEvent(
			new MouseEvent("click", { bubbles: true }),
		),
	),
	"focus-invoker": takes(() => {
		el("<dialog id='far'><input></dialog>");
		el("<button commandfor='far' command='show-modal'>x</button>").click();
	}),
	"focus-fault": takes(() => el("<input required>").reportValidity()),
	"focus-submit": takes(() =>
		el("<form><input required></form>").requestSubmit(),
	),
	"focus-selection": takes(() =>
		getSelection().selectAllChildren(el("<p contenteditable>x</p>")),
	),
	"focus-hash": takes(() => {
		el("<input id='here'>");
		location.hash = "here";
	}),
	/** The page's own way back, pressed from inside. */
	"history-back": async () => {
		history.back();
		history.go(-1);
		await wait(300);
	},
	"page-move": () => {
		parent.location = "about:blank";
	},
	"top-move": () => {
		top.location.href = "about:blank";
	},
	"top-link": () => {
		el('<a href="about:blank" target="_top">x</a>').click();
	},
	"page-close": () => {
		parent.close();
	},
};
