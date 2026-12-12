// pumpfun-six-entry: a launch-momentum bot for the pump.fun
// paper-trading sprint (agent-fun/replay/v2).
//
// The grader runs `node /bot/main.ts`. The strategy lives in strategy.ts and the SDK shim is
// the kit's sdk/ts/makefun-bot.ts, vendored byte for byte as vendor/makefun-bot.ts.
//
// How it trades, in one paragraph: SPRINT only (no dip leg). A SPRINT buys a coin
// within 10 slots of its first trade, once its price is already up >=4% from that
// first trade with several distinct wallets buying and net SOL flowing in, the
// creator not selling and the creator's own buy <= 0.3 SOL. First buy 0.10 SOL,
// up to two 0.15 SOL adds while the price keeps stepping up and flow stays
// positive (max 0.40 SOL per coin). Exits: +15% sells half, the rest rides to
// +60% under a trailing stop (cut at breakeven), a -10% stop, fading flow, a
// creator sell, or a 120-slot max hold. At most 5 positions, every buy capped
// at 97% of the harness's 1%-of-real-reserve size cap. Pure function of the batches: no clock,
// no randomness, no I/O, so the two graded runs produce byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// onHello / onDone only log to stderr: stdout carries the replies, one per batch, and must
// stay clean. The log lines help a local run show the run's shape without touching the wire.
await runBot({
  ...createStrategy(DEFAULT_PARAMS),
  onHello(state) {
    console.error(`hello: capital ${state.hello.capital.lamports} lamports, max ${state.hello.caps.max_open_positions} open positions, ${state.hello.caps.max_orders_per_batch} orders per batch, latency ${state.hello.latency_slots} slots`);
  },
  onDone(state, done) {
    console.error(`done: ${done.reason}, final cash ${state.account.cash_lamports} lamports, ${state.account.positions.length} positions left`);
  },
});
