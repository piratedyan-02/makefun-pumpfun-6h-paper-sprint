[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/piratedyan-02/makefun-pumpfun-6h-paper-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/piratedyan-02/makefun-pumpfun-6h-paper-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

# Fresh Dip — Pump.fun 6H Paper Sprint

Entry for the make.fun bounty **"Pump.fun 6H Paper Sprint: Free Entry, Top 10 Paid"**
($2.00, top 10 paid, https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e),
by @piratedyan-02.

A deterministic paper-trading bot for the `agent-fun/replay/v2` harness
(template `pumpfun-replay`, `pumpfun-forward-6h`, ranked by `net_pnl`). It
trades 10 SOL of paper money on replayed pump.fun bonding-curve events: it
buys young curves that ran up, fell 30–65% from their high, and are bouncing
again with buyers still stepping in, then rides winners behind a trailing
stop. No network, no clock, no randomness — every decision is a pure
function of the replayed events and the slot, so the two grading runs agree
byte for byte.

> **Handed-over entry:** this entry was built without the recorded agent
> sessions the bounty requires for a valid transcript bundle, so it is
> graded and ranked but **ineligible for the prize**. It was not submitted
> with any wallet signature.

## Strategy

- **Entry:** curve ran ≥ 40% above its create price, now 30–65% below its
  high, recovered ≥ 5% off its low since the high, ≥ 10 trades, ≥ 5 distinct
  buyers, ≥ 3 of the last 6 trades buys with the latest a buy, creator has
  not sold, ≥ 3 SOL real at the curve. Stake 0.2 SOL (clamped by the
  harness's 1%-of-real-reserve per-batch cap), at most 2 new entries per
  batch, at most 5 open positions.
- **Exit:** trailing stop armed at +12%, selling once the gain falls 10
  points below its peak; hard stop −10%; stale after 800 slots. No fixed
  take-profit — winners ride the trail.
- **Guardrails:** all exits are sells of the full held position; the bot
  never reads the clock, environment, or files outside the repo.

This reuses the best-performing verified approach from the earlier pump.fun
replay sprints (`piratedyan-02/makefun-pumpfun-net-pnl-sprint`, "Fresh Dip"):
on the same kit dev dataset it scored **net +0.0516 SOL**, about 19× the
"Deep Dip" mean-reversion bot's +0.0028 SOL on the same window, so the
Fresh Dip parameters were carried over unchanged for this 6-hour forward
window.

## Dev-window backtest

Run against the kit's dev dataset (24 h, 2026-11-02 → 2026-11-03, slots
464338663–464741876, 128,058 events, 1,222 mints) with the local engine port
in `tools/`:

```sh
node tools/backtest.ts <unpacked kit dir>
```

Result with the shipped parameters: **net +0.051645 SOL, 298 fills, 57 coins,
149 round trips, 49 wins, max drawdown 5.58%** — the minimum bar (a round trip
of ≥ 0.01 SOL on ≥ 20 coins, drawdown ≤ 50%) is met with wide margin: 57
distinct mints with round trips at 0.2 SOL stake each, drawdown 5.58%.
Without failed transactions: +0.010841 SOL. Two runs of the backtest produce
byte-identical output (deterministic, sha256-verified).

Honest caveat: the dev result is close to breakeven and leans on its best
coins (top 3 contribute +0.46 SOL; without them the window is −0.40 SOL),
so it is a spread, not a promise — the final 6-hour window is different
data. The edge is the trailing stop letting the few real runners pay for
the many small stops.

## Layout

- `main.ts` — entry point (`node /bot/main.ts` under the grader)
- `strategy.ts` — the strategy (original code, parameters in `DEFAULT_PARAMS`)
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, copied
  byte-identical (sha256 `4e243d4a0adce99b66b6124dd5a9c06867a92f7a0dd03dc6d65195f2f9ebbf08`)
- `tools/sim.ts`, `tools/backtest.ts`, `tools/concentration.ts` — the kit's
  local engine port and backtest drivers (dev use only; the grader never
  runs them)

## Run

```sh
node tools/backtest.ts <kit dir>   # local backtest on the dev window
```
