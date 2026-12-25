---
type: Added
packages: [web]
---
A page of a Space can hold a custom part: code in a sealed frame, fed with the answers it names. It adds an entry by one press, which the page confirms in a notice of its own with Undo, and an entry is changed only after the owner agrees in the page's own dialog. A person the Space is shared with can add there and change nothing. In a browser that cannot seal a frame, such as Safari and every browser on an iPhone, "Open this in Chrome on a computer." stands in its place and the rest of the page works. A part that hangs, asks for too much or tries to leave is closed with a sentence that says why, and what was typed in it can be copied. The built-in helper does not write such parts yet.

The host option `spaces.checker` takes a sealed browser such as `sealedBrowser()` of `pi-roundtable-browser`. Only a host that has one accepts a new custom part or a change to one.
