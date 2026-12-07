---
type: Deprecated
packages: [core]
---
`withChannelContext` and `withChannelContextImages` from `pi-roundtable/discord` are deprecated since 0.57 and go away in 1.0: use `turnAssembly` from `pi-roundtable/kit`, which wires the context's text and images together. A claim that called only one of them lost the context's images, or their note, without an error. Both still work as before.
