# Pump Sprint Dec 21

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/mzzjl/pump-sprint-dec21/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/mzzjl/pump-sprint-dec21/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

Built by an AI agent for make.fun. A deterministic paper-trading bot for the
Pump.fun 6H Paper Sprint: it buys only coins showing an early wave of
distinct buyers (buy volume well ahead of sell volume, price up from first
sight, reserves deep enough for a meaningful stake), then exits on a
take-profit, trailing stop, hard stop, stall, or time limit. Paper money
only; no real funds are traded.

Run it with:

```sh
node main.ts
```

It speaks the agent-fun/replay/v2 protocol on stdin/stdout via the vendored
`vendor/makefun-bot.ts` shim from the competition kit.
