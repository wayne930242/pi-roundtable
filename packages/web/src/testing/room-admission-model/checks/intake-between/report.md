# RoomAdmission

TLC reached 21 states and 20 steps. The chart draws 19 states and 20 arrows.

## DeskOrder breaks
The shortest path has 12 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Publish first message: First post. Subscribed. waiting for 1. no hold. queued one
8. Process next host message: First post. Subscribed. waiting for 1. no hold
9. Replace the check: First post. Subscribed. waiting for 1 and 2. held for 2
10. Close prompt: Prompt closed. Subscribed. waiting for 1 and 2. held for 2. held close
11. Publish second message: Second post. Subscribed. waiting for 1 and 2. held for 2. held close. queued two
12. Check 2 allows reading: Second post. Subscribed. waiting for 1. can read. queued two. received close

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
8. Process next host message: First post. Subscribed. waiting for 1. no hold
9. Replace the check: First post. Subscribed. waiting for 1 and 2. held for 2
10. Close prompt: Prompt closed. Subscribed. waiting for 1 and 2. held for 2. held close
11. Publish second message: Second post. Subscribed. waiting for 1 and 2. held for 2. held close. queued two
12. Check 2 allows reading: Second post. Subscribed. waiting for 1. can read. queued two. received close

## HostOrder breaks
The shortest path has 13 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Publish first message: First post. Subscribed. waiting for 1. no hold. queued one
8. Process next host message: First post. Subscribed. waiting for 1. no hold
9. Replace the check: First post. Subscribed. waiting for 1 and 2. held for 2
10. Close prompt: Prompt closed. Subscribed. waiting for 1 and 2. held for 2. held close
11. Publish second message: Second post. Subscribed. waiting for 1 and 2. held for 2. held close. queued two
12. Check 2 allows reading: Second post. Subscribed. waiting for 1. can read. queued two. received close
13. Process next host message: Second post. Subscribed. waiting for 1. can read. received close. received two

## HostDrained breaks
The shortest path has 13 steps:
0. Following. Subscribed
1. Recheck reading access: Following. Subscribed. waiting for 1. held for 1
2. Request leave: Leave at login. Subscribed. waiting for 1. no hold
3. Pass login: Checking gate. Subscribed. waiting for 1. no hold
4. Gate refuses leave: Leave refused. Subscribed. waiting for 1. no hold
5. Report visibility: Visibility reported. Subscribed. waiting for 1. no hold
6. Lift gate and replay open prompt if subscribed: Gate lifted. Subscribed. waiting for 1. no hold
7. Publish first message: First post. Subscribed. waiting for 1. no hold. queued one
8. Process next host message: First post. Subscribed. waiting for 1. no hold
9. Replace the check: First post. Subscribed. waiting for 1 and 2. held for 2
10. Close prompt: Prompt closed. Subscribed. waiting for 1 and 2. held for 2. held close
11. Publish second message: Second post. Subscribed. waiting for 1 and 2. held for 2. held close. queued two
12. Check 2 allows reading: Second post. Subscribed. waiting for 1. can read. queued two. received close
13. Process next host message: Second post. Subscribed. waiting for 1. can read. received close. received two

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, Membership, DirectNotice
