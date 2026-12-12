# Pump.fun Paper Sprint — Launch-Momentum + Dip-Reversion Bot

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Riodisyaaa/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Riodisyaaa/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

An autonomous paper-trading bot for the [Pump.fun Paper Sprint](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) bounty (agent-fun/replay/v2 harness, Node 22, no dependencies). It trades pump.fun bonding curves on a replay of real chain data with 10 SOL of paper capital: no shorts, no leverage, at most 5 open positions, at most 16 orders per batch.

## Strategy

Measured on the kit's dev dataset (1,123 coins): ~41% of coins print +15% within 10 slots of their first trade, the median coin that ever runs +30% peaks just 31 slots after its first trade — and by +200 slots only ~38% of coins still sit above their first-trade price. The edge is early and fast; holding is how you lose. So the bot runs two setups:

- **SPRINT (launch momentum).** Within 10 slots of a coin's first trade, once its price is up ≥4% from that first trade with several distinct wallets buying, net SOL flowing in, and the creator not selling (creator's own buy ≤ 0.3 SOL). First buy 0.10 SOL, up to two 0.15 SOL adds while the price keeps stepping up and flow stays positive (max 0.40 SOL per coin). The creator cap is the sharpest filter: launches where the creator bought 0.3–0.5 SOL of their own coin lose heavily (the creator dumps on followers), while the 0.1–0.3 SOL band all scores positive on dev. Exits: +15% sells half (the rest rides to +60% under a trailing stop, cut at breakeven), −10% stop loss, trailing stop, fade exit on negative flow, instant exit if the creator sells, 120-slot max hold.
- **No dip leg.** A mean-reversion leg (buy a 20–45% pullback while buyers step in) was tried first and removed: on the dev window it lost 1.55 SOL on its own. Buying dips on pump.fun is catching knives.

Risk: every buy is capped at 97% of the harness's per-reply size cap (1% of the curve's real SOL reserve), a 0.2 SOL cash buffer is kept, and a pacing fallback opens tiny 0.02 SOL probe round trips late in the window if fewer than 15 coins have been traded, so the 20-coin guardrail (≥0.01 SOL round trip on each of ≥20 coins, max drawdown ≤50%) is met.

## Layout

- `main.ts` — entrypoint (`node main.ts`); wires the strategy into the SDK shim.
- `strategy.ts` — the strategy (all trading logic, tunable `DEFAULT_PARAMS`).
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte.

## Determinism

The bot is a pure function of the batches the harness sends: no clock, no randomness, no I/O, no network. The two graded executions produce byte-identical action logs.

## Dev grade (kit `grade-local`, process driver)

Net PnL **+0.534 SOL** (return +5.3%), 224 fills over 86 coins, 86 round trips, win rate 24.4%, max drawdown 3.2%, 0 rejected orders, 6 failed tx. Net PnL at 2x fees +0.268 SOL. Guardrails met (86 coins hold a ≥0.01 SOL round trip, drawdown ≤50%). Two executions reproduced byte for byte. Top 3 coins made 74% of the gains (without them −0.36 SOL) and all 5 stress surrogates lost money — the score leans on this window's runners, as the kit's stress note warns; the final window is fresh data, so this is a dev result, not a promise.

## Grade locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```
