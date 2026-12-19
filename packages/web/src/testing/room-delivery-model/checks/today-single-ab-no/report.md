# RoomDelivery

TLC reached 12 states and 13 steps. The chart draws 10 states and 11 arrows.
The chart does not draw 1 steps that stay in one chart state.

## HostDrained breaks
The shortest path has 5 steps:
0. 甲乙均已訂閱
1. 只查核乙: 尚未發送 甲可讀未收 乙查核中
2. 發卡片: 已發卡片 甲可讀未收 乙查核中
3. 準備甲的卡片: 已發卡片 甲準備卡片 乙查核中
4. 接著發訊息: 已發兩則 甲準備卡片 乙查核中
5. 甲的卡片準備完成: 已發兩則 甲收到卡片 乙查核中

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
