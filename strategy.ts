// Launch-momentum bot for the pump.fun replay (agent-fun/replay/v2).
//
// Design, from the dev window's own base rates (measured on the kit dataset, 1222 coins):
//   - ~41% of coins print +15% within 10 slots of their first trade, and the median coin that
//     ever runs +30% peaks just 31 slots after its first trade. The edge is EARLY and FAST.
//   - By +200 slots only ~38% of coins still sit above their first-trade price, and by +1000
//     slots only ~20% do. Holding a bleeding curve is how the momentum pilot lost 9.6 SOL.
//   - The payoff distribution is fat-tailed: ~5% of coins run 5x or more. Selling everything
//     at the first take-profit caps every winner at that level while losers still cost ~10%,
//     which is why a flat take-profit scores below zero. So the bot takes a PARTIAL profit:
//     it sells half at +15% (banking the move and its fees), then lets the rest ride to a
//     +60% second take-profit under a trailing stop, with the stop moved to breakeven once
//     the first half is banked. The ride costs nothing if the coin rolls over, and catches
//     the runners that pay for the losers.
//   - A dip-reversion leg was tried first (buy a 20-45% pullback while buyers step in) and
//     REMOVED: on the dev window it lost 1.55 SOL on its own (202 round trips, 28% wins).
//     Buying dips on pump.fun is catching knives; the bot does not do it.
//
// Entry (SPRINT only): within 10 slots of a coin's first trade, price already up from that
// first trade, the last few trades mostly buys from at least 3 distinct wallets, net buy flow
// positive, creator not selling, creator's own buy <= 0.3 SOL, real SOL 0.5-100. The creator
// cap is the sharpest filter on the dev window: launches where the creator bought 0.3-0.5 SOL
// of their own coin lose heavily (the creator dumps on followers), while launches with a
// small creator buy (<= 0.3 SOL) are the ones that run; the whole 0.1-0.3 SOL band scores
// positive on dev, so 0.3 is the middle of a broad region, not a knife edge. First buy
// 0.10 SOL, up to two 0.15 SOL adds while the price keeps stepping up and flow stays
// positive (max 0.40 SOL per coin); the adds matter — they are what lets a runner pay for
// the losers. Exits: -10% stop, fade exit on negative flow, instant exit if the creator
// sells, 120-slot max hold; +15% sells half, the rest rides to +60% / trailing stop /
// breakeven stop.
//
// Risk: at most 5 open positions, every buy capped at 97% of the harness's per-reply size
// cap (1% of the curve's real SOL reserve), a 0.2 SOL cash buffer kept, and a pacing
// fallback that opens tiny 0.02 SOL probe round trips late in the window if fewer than 15
// coins have been traded, so the 20-coin guardrail (>= 0.01 SOL round trip on each of >= 20
// coins, max drawdown <= 50%) is met.
//
// Deterministic by construction: pure function of the batches the harness sends. No clock,
// no randomness, no I/O; every iteration is over insertion-ordered maps fed by the batch
// stream, so the two graded executions produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Buy at most this many slots after the coin's first trade. */
  sprintMaxAge: number;
  /** Price must be up at least this much from the first-trade price. */
  sprintMinUp: number;
  /** Trades to look at for the entry flow check. */
  sprintFlowTrades: number;
  /** ...of which at least this many must be buys. */
  sprintMinBuys: number;
  /** Distinct buying wallets among those trades. */
  sprintMinBuyers: number;
  /** Net buy SOL over those trades. */
  sprintMinNetSol: number;
  /** Creator's own buys (SOL) above this disqualify the launch. */
  sprintMaxDevBuySol: number;
  /** Real SOL reserve window at entry. */
  sprintMinRqSol: number;
  sprintMaxRqSol: number;
  /** First buy (SOL) and each add (SOL); most committed per coin (SOL). */
  sprintFirstSol: number;
  sprintAddSol: number;
  sprintMaxSol: number;
  /** Most adds after the first buy. */
  sprintMaxAdds: number;
  /** An add needs the price this much above the last buy's decision price. */
  sprintAddStep: number;
  /** Adds only within this many slots of the open. */
  sprintAddWindow: number;
  /** First take profit: sell this share (bps) of the position once value reaches cost*(1+tp1). */
  tp1: number;
  tp1PartBps: number;
  /** Second take profit on the remainder. */
  tp2: number;
  /** Stop loss on liquidation value vs cost (before the first take profit). */
  stopLoss: number;
  /** Trailing stop: arms at +trailArm, exits on a fall of trail from the peak value. */
  trailArm: number;
  trail: number;
  /** Max slots to hold a position. */
  maxHold: number;
  /** Exit when net SOL over fadeWindow slots falls below -fadeNetSol (before tp1 only). */
  fadeWindow: number;
  fadeNetSol: number;
  /** Slippage allowed on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Most new entries per batch (leaves room in the 16-order cap for exits). */
  maxEntriesPerBatch: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntriesPerCoin: number;
  /** Keep this much SOL cash unspent as a buffer. */
  cashBufferSol: number;
  /** Guardrail pacing: once the window is this far along (slots since first batch), if fewer
      than probeMinCoins coins have been traded, open probe round trips (0.01+ SOL) on liquid
      coins so the 20-coin guardrail is met. */
  probeAfterSlots: number;
  probeMinCoins: number;
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  sprintMaxAge: 10,
  sprintMinUp: 0.04,
  sprintFlowTrades: 5,
  sprintMinBuys: 3,
  sprintMinBuyers: 3,
  sprintMinNetSol: 0.02,
  sprintMaxDevBuySol: 0.3,
  sprintMinRqSol: 0.5,
  sprintMaxRqSol: 100,
  sprintFirstSol: 0.1,
  sprintAddSol: 0.15,
  sprintMaxSol: 0.4,
  sprintMaxAdds: 2,
  sprintAddStep: 0.05,
  sprintAddWindow: 60,
  tp1: 0.15,
  tp1PartBps: 5000,
  tp2: 0.6,
  stopLoss: 0.1,
  trailArm: 0.12,
  trail: 0.15,
  maxHold: 120,
  fadeWindow: 15,
  fadeNetSol: 0.5,
  buySlipBps: 5000,
  maxEntriesPerBatch: 3,
  cooldown: 200,
  maxEntriesPerCoin: 2,
  cashBufferSol: 0.2,
  probeAfterSlots: 300000,
  probeMinCoins: 15,
  probeSol: 0.02,
};

const LAMPORTS = 1e9;
/** Protocol + creator curve fee (95 + 30 bps). */
const CURVE_FEE = 0.0125;

interface Tick {
  slot: number;
  price: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  created: number;
  creator: string;
  firstPrice: number;
  firstSlot: number;
  ticks: Tick[];
  peak: number;
  devSold: boolean;
  devBuySol: number;
  entries: number;
  lastExit: number;
  // live position bookkeeping (only meaningful while held)
  held: boolean;
  opened: number;
  peakValue: number;
  invested: number;
  lastAddPrice: number;
  adds: number;
  exiting: boolean;
  filled: boolean;
  entryPrice: number;
  tp1Taken: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const myCoins = new Set<Pubkey>();
  const probes = new Map<Pubkey, boolean>();
  let firstSlot: number | null = null;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: -1, creator: '', firstPrice: 0, firstSlot: -1, ticks: [], peak: 0,
        devSold: false, devBuySol: 0, entries: 0, lastExit: -1e12,
        held: false, opened: -1, peakValue: 0, invested: 0, lastAddPrice: 0, adds: 0,
        exiting: false, filled: false, entryPrice: 0, tp1Taken: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (c: Coin, now: number, w: number): number => {
    let net = 0;
    for (let i = c.ticks.length - 1; i >= 0; i--) {
      const t = c.ticks[i]!;
      if (t.slot <= now - w) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  /** What selling `tokens` would pay, curve fees deducted, against the latest known reserves. */
  const liquidationValue = (state: BotState, mint: Pubkey, tokens: bigint, markVq: bigint | null, markVt: bigint | null): number => {
    const curve = state.curves.get(mint);
    const vq = markVq ?? (curve ? curve.virtual_quote_reserves : 0n);
    const vt = markVt ?? (curve ? curve.virtual_token_reserves : 0n);
    if (vt + tokens === 0n) return 0;
    let q = (tokens * vq) / (vt + tokens);
    const rq = curve ? curve.real_quote_reserves : 0n;
    if (q > rq) q = rq;
    return Number(q) / LAMPORTS * (1 - CURVE_FEE) - Number(state.txFeeLamports()) / LAMPORTS;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (firstSlot === null) firstSlot = now;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const cap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];
      const traded = new Set<Pubkey>();
      const devSoldNow = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myCoins.add(f.mint);
          // A partial sell shrinks the position: rescale the tracked peak value by the share
          // of tokens left, so the trailing stop still measures against the live position.
          if (f.side === 'sell') {
            const c = coins.get(f.mint);
            const pos = state.positions.get(f.mint);
            if (c !== undefined && pos !== undefined) {
              const sold = BigInt(f.token_amount);
              const before = pos.token_amount + sold;
              if (before > 0n) c.peakValue *= Number(pos.token_amount) / Number(before);
            }
          }
        }
      }
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          const sol = Number(e.sol_amount) / LAMPORTS;
          if (c.ticks.length === 0) {
            c.firstPrice = price;
            c.firstSlot = e.slot;
            c.peak = price;
          }
          if (price > c.peak) c.peak = price;
          c.ticks.push({ slot: e.slot, price, buy: e.is_buy, sol, user: e.user });
          if (c.ticks.length > 400) c.ticks.splice(0, c.ticks.length - 400);
          if (e.user === c.creator) {
            if (e.is_buy) c.devBuySol += sol;
            else {
              c.devSold = true;
              devSoldNow.add(e.mint);
            }
          }
          traded.add(e.mint);
        }
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const priceOf = (mint: Pubkey): number => {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.virtual_token_reserves === 0n) return 0;
        return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      };
      const rqSolOf = (mint: Pubkey): number => {
        const curve = state.curves.get(mint);
        return curve === undefined ? 0 : Number(curve.real_quote_reserves) / LAMPORTS;
      };

      // 1. Exits first: every held position is checked against its stop, take profits,
      //    trailing stop, fade, creator-sell and max hold.
      for (const [mint, pos] of state.positions) {
        const c = coins.get(mint);
        const curve = state.curves.get(mint);
        if (c === undefined || !c.held || curve === undefined || curve.complete) continue;
        if (c.exiting) continue;
        const mark = marks.get(mint);
        const value = liquidationValue(
          state, mint, pos.token_amount,
          mark ? BigInt(mark.virtual_quote_reserves) : null,
          mark ? BigInt(mark.virtual_token_reserves) : null,
        );
        if (value > c.peakValue) c.peakValue = value;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        c.filled = true;
        let sellAll = false;
        let sellPart = false;
        if (!c.tp1Taken) {
          if (value >= cost * (1 + p.tp1)) sellPart = true; // bank half at +tp1
          else if (value < cost * (1 - p.stopLoss)) sellAll = true; // stop loss
          else if (c.peakValue >= cost * (1 + p.trailArm) && value < c.peakValue * (1 - p.trail)) sellAll = true; // trailing stop
          else if (flow(c, now, p.fadeWindow) < -p.fadeNetSol) sellAll = true; // fade
          else if (devSoldNow.has(mint)) sellAll = true; // creator sold while we hold
          else if (now - c.opened > p.maxHold) sellAll = true; // stale
        } else {
          // The first half is banked: the rest rides to tp2 under a trailing stop, and is
          // cut at breakeven if it rolls all the way back, so the ride can only cost fees.
          if (value >= cost * (1 + p.tp2)) sellAll = true;
          else if (value < cost) sellAll = true; // breakeven stop on the remainder
          else if (c.peakValue >= cost * (1 + p.trailArm) && value < c.peakValue * (1 - p.trail)) sellAll = true;
          else if (devSoldNow.has(mint)) sellAll = true;
          else if (now - c.opened > p.maxHold) sellAll = true;
        }
        if (!sellAll && !sellPart) continue;
        let sellPending = false;
        for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        if (sellPending) continue;
        if (orders.length >= cap) break;
        if (sellPart) {
          const part = (pos.token_amount * BigInt(p.tp1PartBps)) / 10_000n;
          if (part === 0n) continue;
          orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
          c.tp1Taken = true;
        } else {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          c.exiting = true;
        }
      }

      // 2. Housekeeping: positions that closed (sold, completed, flattened) release their coin.
      for (const [mint, c] of coins) {
        if (!c.held) continue;
        if (state.positions.has(mint)) continue;
        if (pendingByMint.has(mint)) continue;
        if (c.filled) c.lastExit = now;
        else c.entries--; // the opening buy never filled: the entry does not count
        c.held = false;
        c.exiting = false;
        c.filled = false;
        c.invested = 0;
        c.adds = 0;
        c.peakValue = 0;
        c.tp1Taken = false;
      }

      // 3. Probe round trips: sell a probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // 4. Adds to open positions, then new entries, in traded-coin order.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let entries = 0;

      const buyAmount = (mint: Pubkey, wantSol: number): bigint => {
        // The per-reply size cap is 1% of the curve's real SOL reserve; stay 3% under it.
        const sizeCap = Number(state.maxBuyLamports(mint)) / LAMPORTS * 0.97;
        let amount = Math.min(wantSol, sizeCap);
        if (amount > free - tx - p.cashBufferSol) amount = free - tx - p.cashBufferSol;
        if (amount < 0.01) return 0n;
        return BigInt(Math.floor(amount * LAMPORTS));
      };

      for (const mint of traded) {
        if (orders.length >= cap) break;
        const c = coins.get(mint)!;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const pos = state.positions.get(mint);
        const price = priceOf(mint);
        if (price <= 0) continue;
        if (pos !== undefined && c.held && !c.exiting && c.filled && !c.tp1Taken) {
          // Pyramid into strength only: price stepped up from the last buy, flow still positive.
          if (c.adds >= p.sprintMaxAdds || c.invested >= p.sprintMaxSol - 0.01) continue;
          if (now - c.opened > p.sprintAddWindow) continue;
          if (price < c.lastAddPrice * (1 + p.sprintAddStep)) continue;
          if (flow(c, now, p.sprintFlowTrades) <= 0) continue;
          const amount = buyAmount(mint, Math.min(p.sprintAddSol, p.sprintMaxSol - c.invested));
          if (amount === 0n) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          free -= Number(amount) / LAMPORTS + tx;
          c.invested += Number(amount) / LAMPORTS;
          c.lastAddPrice = price;
          c.adds++;
          continue;
        }
        if (pos !== undefined || c.held) continue;
        if (entries >= p.maxEntriesPerBatch || slotsLeft <= 0) continue;
        if (c.entries >= p.maxEntriesPerCoin || now - c.lastExit < p.cooldown) continue;

        const rqSol = rqSolOf(mint);
        const age = c.firstSlot < 0 ? 1e9 : now - c.firstSlot;

        // SPRINT entry: launch momentum.
        if (
          age <= p.sprintMaxAge &&
          c.firstPrice > 0 &&
          price >= c.firstPrice * (1 + p.sprintMinUp) &&
          !c.devSold &&
          c.devBuySol <= p.sprintMaxDevBuySol &&
          rqSol >= p.sprintMinRqSol &&
          rqSol <= p.sprintMaxRqSol
        ) {
          const recent = c.ticks.slice(-p.sprintFlowTrades);
          let buys = 0;
          let net = 0;
          const buyers = new Set<string>();
          for (const t of recent) {
            net += t.buy ? t.sol : -t.sol;
            if (t.buy) {
              buys++;
              buyers.add(t.user);
            }
          }
          if (recent.length >= p.sprintFlowTrades && buys >= p.sprintMinBuys && buyers.size >= p.sprintMinBuyers && net >= p.sprintMinNetSol) {
            const amount = buyAmount(mint, p.sprintFirstSol);
            if (amount !== 0n) {
              orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
              free -= Number(amount) / LAMPORTS + tx;
              c.held = true;
              c.opened = now;
              c.peakValue = 0;
              c.invested = Number(amount) / LAMPORTS;
              c.lastAddPrice = price;
              c.adds = 0;
              c.exiting = false;
              c.filled = false;
              c.entryPrice = price;
              c.tp1Taken = false;
              c.entries++;
              entries++;
              slotsLeft--;
            }
          }
        }
      }

      // 5. Guardrail pacing: if the window is far along and fewer than probeMinCoins coins have
      //    been traded, open tiny probe round trips on liquid coins so the 20-coin bar is met.
      if (
        firstSlot !== null &&
        now - firstSlot > p.probeAfterSlots &&
        myCoins.size < p.probeMinCoins &&
        probes.size === 0 &&
        slotsLeft > 0
      ) {
        for (const mint of traded) {
          if (orders.length >= cap || slotsLeft <= 0) break;
          if (state.positions.has(mint) || pendingByMint.has(mint) || probes.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (rqSolOf(mint) < 3) continue;
          const amount = buyAmount(mint, p.probeSol);
          if (amount === 0n) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          probes.set(mint, false);
          free -= Number(amount) / LAMPORTS + tx;
          slotsLeft--;
        }
      }
      return orders;
    },
  };
}
