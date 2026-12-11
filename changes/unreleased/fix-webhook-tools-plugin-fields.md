---
type: Changed
packages: [core]
---
`definePlugin` and the host refuse a plugin with a field a plugin does not have, such as `tools` or `services` written beside `setup` instead of returned from it, with a `PluginError` that names the field and the plugin's fields. Such a field was ignored before, so what it held silently never took effect.
