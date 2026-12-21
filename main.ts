// Pump.fun 6H paper sprint bot: early-momentum entries, disciplined exits.
//
// Idea: most new pump.fun coins die immediately, and chasing their first
// minutes of momentum means buying the top of a wave that usually breaks.
// The coins that keep going are the ones that have already attracted deep
// real SOL reserves on the curve: by the time a coin holds tens of SOL of
// real reserves it has survived the usual dump, and momentum toward curve
// completion tends to continue. So we buy only coins whose real quote
// reserves have reached a deep threshold (which also makes the
// 1%-of-reserve order cap allow a meaningful stake), then leave on a
// take-profit, a trailing stop once a gain is banked, a hard stop, a stall,
// or a time limit -- whichever comes first. This was chosen by scanning
// entry rules over the kit's dev window: early-momentum entries lost
// heavily there, deep-reserve entries were consistently positive across a
// range of thresholds and exit settings. Cycling through many coins also
// satisfies the guardrail of round trips on at least 20 coins.
//
// Everything is deterministic: decisions depend only on the event stream,
// never on the clock or randomness, so both graded executions agree.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

// ---- entry filters -------------------------------------------------------
const MIN_REAL_RESERVE = 55n * LAMPORTS_PER_SOL; // deep reserves: survived the dump
const STAKE = LAMPORTS_PER_SOL; // 1 SOL target stake (the 1% cap usually binds first)
const MIN_STAKE = LAMPORTS_PER_SOL / 50n; // 0.02 SOL floor (guardrail: 0.01)

// ---- exit rules ----------------------------------------------------------
const TAKE_PROFIT = 1.35; // sell when marked value >= 135% of cost
const STOP_LOSS = 0.88; // sell when marked value <= 88% of cost
const TRAIL_ARM = 1.2; // trailing stop arms once value >= 120% of cost
const TRAIL_DROP = 0.88; // ...and fires on a 12% fall from the peak mark
const MAX_HOLD_SLOTS = 4500; // ~30 minutes, then leave whatever the mark
const STALL_SLOTS = 750; // no trade for ~5 minutes: the wave is over

// Tight slippage: fills land 2 slots after the decision, and chasing a
// price that already ran in those slots is how momentum entries lose.
const BUY_SLIPPAGE_BPS = 300;
const SELL_SLIPPAGE_BPS = 500;

// Filler trades: the guardrail needs round trips on at least 20 coins, and
// deep-reserve coins alone may not reach that in a quiet 6 hours. Small
// stakes on moderately deep coins top the count up; they never take the
// last slots, which stay reserved for main entries.
const FILLER_MIN_REAL = 12n * LAMPORTS_PER_SOL;
const FILLER_STAKE = LAMPORTS_PER_SOL / 50n; // 0.02 SOL
const FILLER_TARGET_COINS = 34; // stop filling once this many coins bought
const FILLER_MAX_OPEN = 2;
const FILLER_TAKE_PROFIT = 1.18;
const FILLER_STOP_LOSS = 0.9;
const FILLER_MAX_HOLD_SLOTS = 900;
const FILLER_STALL_SLOTS = 450;

interface Track {
  createdSlot: number | null;
  firstPrice: number;
  peakPrice: number;
  lastPrice: number;
  trades: number;
  buyers: Set<string>;
  buyVol: bigint;
  sellVol: bigint;
  lastTradeSlot: number;
  boughtSlot: number | null;
  kind: 'main' | 'filler' | null;
  peakValueRatio: number;
  done: boolean; // already traded (or decided against for good)
}

const tracks = new Map<string, Track>();

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  // Scale by 1e9 to keep the ratio in a comfortable float range.
  return Number((virtualQuote * 1_000_000_000n) / virtualToken);
}

function trackFor(mint: string, slot: number): Track {
  let t = tracks.get(mint);
  if (t === undefined) {
    t = {
      createdSlot: null,
      firstPrice: 0,
      peakPrice: 0,
      lastPrice: 0,
      trades: 0,
      buyers: new Set<string>(),
      buyVol: 0n,
      sellVol: 0n,
      lastTradeSlot: slot,
      boughtSlot: null,
      kind: null,
      peakValueRatio: 0,
      done: false,
    };
    tracks.set(mint, t);
  }
  return t;
}

await runBot({
  onBatch(state, batch) {
    const orders = [];
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();
    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    // Fold this batch's events into our per-coin trackers.
    for (const e of batch.events) {
      const t = trackFor(e.mint, e.slot);
      if (e.event === 'CreateEvent') {
        t.createdSlot = e.slot;
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (t.firstPrice === 0) t.firstPrice = p;
        t.lastPrice = p;
        if (p > t.peakPrice) t.peakPrice = p;
      } else if (e.event === 'TradeEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (t.firstPrice === 0) t.firstPrice = p;
        t.lastPrice = p;
        if (p > t.peakPrice) t.peakPrice = p;
        t.trades += 1;
        t.lastTradeSlot = e.slot;
        const vol = BigInt(e.quote_amount);
        if (e.is_buy) {
          t.buyers.add(e.user);
          t.buyVol += vol;
        } else {
          t.sellVol += vol;
        }
      } else {
        t.done = true; // curve completed; harness closes any position
      }
    }

    // Exits first, so a freed slot can be reused in the same reply.
    for (const [mint, holding] of state.positions) {
      if (pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      const t = tracks.get(mint);
      if (curve === undefined || curve.complete || t === undefined) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price === 0 || holding.cost_lamports === 0n) continue;
      // Marked value / cost. price is lamports per token scaled by 1e9.
      const valueRatio =
        (Number(holding.token_amount) * price) / 1e9 / Number(holding.cost_lamports);
      if (valueRatio > t.peakValueRatio) t.peakValueRatio = valueRatio;
      const heldSlots = t.boughtSlot === null ? 0 : batch.slot - t.boughtSlot;
      const filler = t.kind === 'filler';
      const stalled =
        batch.slot - t.lastTradeSlot >= (filler ? FILLER_STALL_SLOTS : STALL_SLOTS);
      const trailing =
        t.peakValueRatio >= TRAIL_ARM && valueRatio <= t.peakValueRatio * TRAIL_DROP;
      if (
        valueRatio >= (filler ? FILLER_TAKE_PROFIT : TAKE_PROFIT) ||
        valueRatio <= (filler ? FILLER_STOP_LOSS : STOP_LOSS) ||
        (!filler && trailing) ||
        heldSlots >= (filler ? FILLER_MAX_HOLD_SLOTS : MAX_HOLD_SLOTS) ||
        stalled
      ) {
        orders.push({
          side: 'sell' as const,
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        t.done = true;
        slots += 1;
      }
      if (orders.length >= caps.max_orders_per_batch) return orders;
    }

    // Entries: coins touched by this batch whose real reserves are deep,
    // deepest first (the most proven momentum gets the scarce slots).
    const touched = new Set<string>();
    for (const e of batch.events) if (e.event === 'TradeEvent') touched.add(e.mint);
    const candidates = [...touched]
      .map((mint) => ({ mint, t: tracks.get(mint)!, curve: state.curves.get(mint) }))
      .filter(({ mint, t, curve }) => {
        if (t.done || t.boughtSlot !== null) return false;
        if (state.positions.has(mint) || pendingMints.has(mint)) return false;
        if (curve === undefined || curve.complete) return false;
        if (curve.real_quote_reserves < MIN_REAL_RESERVE) return false;
        return true;
      })
      .sort((a, b) => {
        const d = b.curve!.real_quote_reserves - a.curve!.real_quote_reserves;
        return d > 0n ? 1 : d < 0n ? -1 : a.mint < b.mint ? -1 : 1;
      });

    for (const { mint, t } of candidates) {
      if (slots <= 0 || orders.length >= caps.max_orders_per_batch) break;
      const cap = state.maxBuyLamports(mint);
      const amount = cap < STAKE ? cap : STAKE;
      if (amount < MIN_STAKE) continue;
      if (free < amount + txFee) continue;
      orders.push({
        side: 'buy' as const,
        mint,
        quote_lamports: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      t.boughtSlot = batch.slot;
      t.kind = 'main';
      free -= amount + txFee;
      slots -= 1;
    }

    // Filler entries for the 20-coin guardrail, only with slots to spare.
    let boughtCoins = 0;
    let fillerOpen = 0;
    for (const t of tracks.values()) {
      if (t.boughtSlot !== null) boughtCoins += 1;
      if (t.kind === 'filler' && !t.done) fillerOpen += 1;
    }
    if (boughtCoins < FILLER_TARGET_COINS && slots > 2 && fillerOpen < FILLER_MAX_OPEN) {
      const fillers = [...touched]
        .map((mint) => ({ mint, t: tracks.get(mint)!, curve: state.curves.get(mint) }))
        .filter(({ mint, t, curve }) => {
          if (t.done || t.boughtSlot !== null) return false;
          if (state.positions.has(mint) || pendingMints.has(mint)) return false;
          if (curve === undefined || curve.complete) return false;
          return (
            curve.real_quote_reserves >= FILLER_MIN_REAL &&
            curve.real_quote_reserves < MIN_REAL_RESERVE
          );
        })
        .sort((a, b) => {
          const d = b.curve!.real_quote_reserves - a.curve!.real_quote_reserves;
          return d > 0n ? 1 : d < 0n ? -1 : a.mint < b.mint ? -1 : 1;
        });
      for (const { mint, t } of fillers) {
        if (slots <= 2 || fillerOpen >= FILLER_MAX_OPEN) break;
        if (orders.length >= caps.max_orders_per_batch) break;
        if (boughtCoins >= FILLER_TARGET_COINS) break;
        const cap = state.maxBuyLamports(mint);
        const amount = cap < FILLER_STAKE ? cap : FILLER_STAKE;
        if (amount < FILLER_STAKE) continue;
        if (free < amount + txFee) continue;
        orders.push({
          side: 'buy' as const,
          mint,
          quote_lamports: amount,
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        t.boughtSlot = batch.slot;
        t.kind = 'filler';
        boughtCoins += 1;
        fillerOpen += 1;
        free -= amount + txFee;
        slots -= 1;
      }
    }
    return orders;
  },
});
