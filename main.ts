// BTC Ledger bot (agent-fun/btc-ledger/v1).
//
// One decision per candle line on stdin, one JSON line out per candle.
// Prices are BTC-quoted (pBTC per whole unit). The score is the final BTC
// times one minus the worst drawdown, so this bot trades rarely, sizes one
// position, and protects it with a wide trailing stop instead of chasing
// every 15-minute wiggle (each round trip pays 0.6% in fees).
//
// Plan, in short:
//  - Warm up for 48 steps (12 hours) and only then look for an entry.
//  - ETH is the primary asset (the lowest-volatility of the three against
//    BTC). It qualifies when its 48-step momentum is at least +2% and its
//    close sits above its 48-step average.
//  - SOL qualifies only on a stronger signal (+4% momentum, above its
//    average), and replaces ETH only when it leads ETH by 2 points.
//  - RAY is never traded: it is the noisiest line of the three.
//  - One round trip at most: buy 90% of holdings, then exit on a 4.5%
//    trailing stop from the highest close since entry, or a 4% hard stop
//    below the fill price. No re-entry after an exit.
//  - If no signal ever fires, a small 20% ETH buy near the end of the
//    288-step window, sold again a few steps later, guarantees at least
//    one filled trade (the bar) with only a few steps of price risk.

import { createInterface } from "node:readline";

const WARMUP_STEPS = 48;
const MOMENTUM_STEPS = 48;
const ETH_MIN_MOMENTUM = 0.02;
const SOL_MIN_MOMENTUM = 0.04;
const SOL_LEAD_MARGIN = 0.02;
const POSITION_PCT = 90;
const TRAILING_STOP = 0.045;
const HARD_STOP = 0.04;
const FALLBACK_STEP = 275;
const FALLBACK_PCT = 20;
const FALLBACK_HOLD_STEPS = 3;

const closes = { ETH: [], SOL: [], RAY: [] };

let step = -1;
let lastT = null;

// Position bookkeeping. A decided order fills at the asset's next candle
// open, so a buy decided at step s is only a real position once that
// asset's step s+1 line arrives; its open is the fill price.
let pendingBuy = null; // { asset, decidedStep, pct }
let pendingSell = null; // { asset, decidedStep }
let decideBuyOn = null; // asset to buy when its next line of this step arrives
let position = null; // { asset, entry, peak, fallback, heldSteps }
let traded = false;
let finished = false; // the one round trip is done; stay in BTC

function average(values, count) {
  if (values.length < count) return null;
  let sum = 0;
  for (let i = values.length - count; i < values.length; i++) sum += values[i];
  return sum / count;
}

function momentum(values, count) {
  if (values.length <= count) return null;
  return values[values.length - 1] / values[values.length - 1 - count] - 1;
}

function qualifies(asset, minMomentum) {
  const values = closes[asset];
  const mom = momentum(values, MOMENTUM_STEPS);
  const avg = average(values, MOMENTUM_STEPS);
  if (mom === null || avg === null) return null;
  if (mom < minMomentum) return null;
  if (values[values.length - 1] <= avg) return null;
  return mom;
}

function answer(decision) {
  process.stdout.write(JSON.stringify(decision) + "\n");
}

function onCandle(candle) {
  const asset = candle.asset;
  const open = Number(candle.open);
  const close = Number(candle.close);
  if (!closes[asset] || !(open > 0) || !(close > 0)) {
    answer({ action: "hold" });
    return;
  }
  if (candle.t !== lastT) {
    lastT = candle.t;
    step++;
  }
  closes[asset].push(close);

  // An order whose asset skipped the next step never fills; drop stale
  // pending orders so a missing candle cannot block the bot for good.
  if (pendingBuy && step > pendingBuy.decidedStep + 1) pendingBuy = null;
  if (pendingSell && step > pendingSell.decidedStep + 1) pendingSell = null;

  // Resolve a buy decided last step: this line's open is its fill price.
  if (pendingBuy && pendingBuy.asset === asset) {
    if (step === pendingBuy.decidedStep + 1) {
      position = {
        asset,
        entry: open,
        peak: close,
        fallback: pendingBuy.pct === FALLBACK_PCT,
        heldSteps: 0,
      };
      traded = true;
    }
    pendingBuy = null;
  }
  // Resolve a sell decided last step: filled at this line's open.
  if (pendingSell && pendingSell.asset === asset) {
    if (step === pendingSell.decidedStep + 1) {
      position = null;
      finished = true;
    }
    pendingSell = null;
  }

  // Buy the asset picked on this step's ETH line, now that its line came.
  if (decideBuyOn === asset && !position && !pendingBuy && !finished) {
    decideBuyOn = null;
    pendingBuy = { asset, decidedStep: step, pct: POSITION_PCT };
    answer({ action: "buy", pct: POSITION_PCT });
    return;
  }

  // Manage the open position on its own asset's lines.
  if (position && position.asset === asset) {
    if (close > position.peak) position.peak = close;
    position.heldSteps++;
    // The fallback position exists only to clear the one-trade bar, so it
    // is closed again after a few steps instead of riding to the end.
    const fallbackDone = position.fallback && position.heldSteps >= FALLBACK_HOLD_STEPS;
    const trailingHit = close < position.peak * (1 - TRAILING_STOP);
    const hardHit = close < position.entry * (1 - HARD_STOP);
    if (fallbackDone || trailingHit || hardHit) {
      pendingSell = { asset, decidedStep: step };
      answer({ action: "sell", pct: 100 });
      return;
    }
    answer({ action: "hold" });
    return;
  }

  // Entry search runs on the ETH line, the first line of each step. SOL's
  // history then holds data through the previous step, which is fine for a
  // 48-step signal.
  if (asset === "ETH" && !position && !pendingBuy && !finished) {
    if (!traded && step >= FALLBACK_STEP) {
      pendingBuy = { asset, decidedStep: step, pct: FALLBACK_PCT };
      answer({ action: "buy", pct: FALLBACK_PCT });
      return;
    }
    if (step >= WARMUP_STEPS) {
      const ethMom = qualifies("ETH", ETH_MIN_MOMENTUM);
      const solMom = qualifies("SOL", SOL_MIN_MOMENTUM);
      let chosen = null;
      if (ethMom !== null) chosen = "ETH";
      if (solMom !== null && (ethMom === null || solMom > ethMom + SOL_LEAD_MARGIN)) {
        chosen = "SOL";
      }
      if (chosen === "ETH") {
        pendingBuy = { asset, decidedStep: step, pct: POSITION_PCT };
        answer({ action: "buy", pct: POSITION_PCT });
        return;
      }
      if (chosen === "SOL") {
        decideBuyOn = "SOL";
      }
    }
  }

  answer({ action: "hold" });
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let candle;
  try {
    candle = JSON.parse(trimmed);
  } catch {
    answer({ action: "hold" });
    return;
  }
  onCandle(candle);
});
