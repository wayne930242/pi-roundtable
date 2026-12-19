---
type: Fixed
packages: [core]
---
The router now skips a scheduled turn that carries an approval binding if the channel's claim cannot preserve it.
Claims that handle these turns must implement `backgroundWithApproval` alongside `background`.
