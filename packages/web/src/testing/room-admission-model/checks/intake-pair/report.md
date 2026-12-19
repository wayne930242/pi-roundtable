# RoomAdmission

TLC reached 16 states and 17 steps. The chart draws 16 states and 17 arrows.

## HostDrained breaks
The shortest path has 12 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Publish first message: First post. Subscribed. waiting for 1. no hold. queued one
8. Close prompt: Prompt closed. Subscribed. waiting for 1. no hold. queued one
9. Process next host message: Prompt closed. Subscribed. waiting for 1. no hold
10. Publish second message: Second post. Subscribed. waiting for 1. no hold. queued two
11. Process next host message: Second post. Subscribed. waiting for 1. no hold
12. Check 1 allows reading: Second post. Subscribed. can read

## DeskDrained breaks
The shortest path has 12 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Publish first message: First post. Subscribed. waiting for 1. no hold. queued one
8. Close prompt: Prompt closed. Subscribed. waiting for 1. no hold. queued one
9. Process next host message: Prompt closed. Subscribed. waiting for 1. no hold
10. Publish second message: Second post. Subscribed. waiting for 1. no hold. queued two
11. Process next host message: Second post. Subscribed. waiting for 1. no hold
12. Check 1 allows reading: Second post. Subscribed. can read

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, Membership, DirectNotice
