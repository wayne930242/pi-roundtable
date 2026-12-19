# RoomAdmission

TLC reached 21 states and 23 steps. The chart draws 20 states and 23 arrows.

## HostDrained breaks
The shortest path has 13 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Replace the check: Following. Subscribed. waiting for 1 and 2. held for 2
3. Request leave: Leave at login. Subscribed. waiting for 1 and 2. no hold
4. Pass login: Checking gate. Subscribed. waiting for 1 and 2. no hold
5. Gate refuses leave: Leave refused. Subscribed. waiting for 1 and 2. no hold
6. Report visibility: Visibility reported. Subscribed. waiting for 1 and 2. no hold
7. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1 and 2. no hold
8. Publish first message: First post. Subscribed. waiting for 1 and 2. no hold. queued one
9. Close prompt: Prompt closed. Subscribed. waiting for 1 and 2. no hold. queued one
10. Process next host message: Prompt closed. Subscribed. waiting for 1 and 2. no hold
11. Publish second message: Second post. Subscribed. waiting for 1 and 2. no hold. queued two
12. Process next host message: Second post. Subscribed. waiting for 1 and 2. no hold
13. Check 2 allows reading: Second post. Subscribed. waiting for 1. can read

## DeskDrained breaks
The shortest path has 13 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Replace the check: Following. Subscribed. waiting for 1 and 2. held for 2
3. Request leave: Leave at login. Subscribed. waiting for 1 and 2. no hold
4. Pass login: Checking gate. Subscribed. waiting for 1 and 2. no hold
5. Gate refuses leave: Leave refused. Subscribed. waiting for 1 and 2. no hold
6. Report visibility: Visibility reported. Subscribed. waiting for 1 and 2. no hold
7. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1 and 2. no hold
8. Publish first message: First post. Subscribed. waiting for 1 and 2. no hold. queued one
9. Close prompt: Prompt closed. Subscribed. waiting for 1 and 2. no hold. queued one
10. Process next host message: Prompt closed. Subscribed. waiting for 1 and 2. no hold
11. Publish second message: Second post. Subscribed. waiting for 1 and 2. no hold. queued two
12. Process next host message: Second post. Subscribed. waiting for 1 and 2. no hold
13. Check 2 allows reading: Second post. Subscribed. waiting for 1. can read

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, Membership, DirectNotice
