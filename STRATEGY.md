# Strategy

The score is the final BTC times one minus the worst drawdown, every trade
pays 0.3%, and an order fills at the next candle's open. Frequent trading
therefore bleeds fees and deepens drawdowns, so this bot trades at most one
round trip and spends most of the window in BTC.

## Entry

- The bot warms up for 48 steps (12 hours) before it can enter.
- ETH is the primary asset: of the three lines it has the lowest
  volatility against BTC, which suits a drawdown-penalized score. ETH
  qualifies when its 48-step momentum (close now vs close 48 steps ago) is
  at least +2% and its close is above its 48-step average.
- SOL qualifies only on a stronger signal: 48-step momentum of at least
  +4% and close above its 48-step average. When both qualify, SOL is
  chosen only if its momentum leads ETH's by more than 2 percentage
  points; otherwise ETH is bought.
- RAY is never traded: it is the noisiest of the three lines.
- The buy is 90% of total holdings. It is decided on the ETH line of a
  step (the first line of the step); a SOL buy is decided on that same
  step's SOL line. Either fills at the asset's next candle open.

## Exit

- A trailing stop sells the whole position when the close falls 4.5%
  below the highest close since entry.
- A hard stop sells when the close falls 4% below the fill price.
- After an exit the bot never re-enters: one round trip per window.

## The one-trade bar

An entry with no filled trade takes no prize, so if no signal has fired
by step 275 of the 288-step window, the bot buys 20% in ETH and sells it
again three steps later. That clears the bar with only a few steps of
price risk and a small, known fee cost.

## Robustness choices

The final window is recorded after entries close, so the parameters are
kept round and conservative rather than fitted to the practice window:
a 12-hour trend filter, a single position, wide stops, and no re-entry.
In a falling market the filter simply never fires and the bot keeps its
BTC apart from the small fallback trade; in a rising market it rides one
confirmed trend and lets the trailing stop decide the exit.
