# RoomAdmission

TLC reached 297 states and 532 steps. The chart draws 173 states and 402 arrows.

## DeskDrained breaks
The shortest path has 7 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Check 1 allows reading: Gate lifted. Subscribed. can read

## DeskOrder breaks
The shortest path has 9 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Check 1 allows reading: Gate lifted. Subscribed. can read
8. Publish first message: First post. Subscribed. can read. queued one
9. Close prompt: Prompt closed. Subscribed. can read. queued one. received close

## HostDrained breaks
The shortest path has 9 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Publish first message: First post. Subscribed. waiting for 1. no hold. queued one
8. Process next host message: First post. Subscribed. waiting for 1. no hold
9. Check 1 allows reading: First post. Subscribed. can read

## HostOrder breaks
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
10. Check 1 allows reading: Prompt closed. Subscribed. can read
11. Publish second message: Second post. Subscribed. can read. queued two
12. Process next host message: Second post. Subscribed. can read. received two

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, Membership, DirectNotice
