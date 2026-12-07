# Strategy

The score is final BTC × (1 − worst drawdown), where drawdown is measured from the running peak in equity.

The bot follows trends using a 32-candle moving average for each asset. It enters when the close is more than 0.8% above the moving average and the 32-candle return exceeds 1.5% for eight consecutive candles. A regular buy targets 25% of equity, subject to available BTC. The bot signals a full exit when the close falls more than 0.8% below the moving average or the 32-candle return falls below −0.8%. A 24-step cooldown follows each exit signal before regular reentry into that asset.

A drawdown of more than 3% from peak equity triggers liquidation and suspends buys for 48 steps. From step 192, a fallback buy targets 20% of equity if no trade has filled, there are no open positions or pending orders, and the asset has recorded more than 32 closes. Orders are eligible to fill at the asset’s open in the next step.

The parameters were selected for robustness across split windows, stress windows, and bootstrap resampling. The practice-window score was 1.0249 versus 1.0204 for the previous version, with better scores in the worst-case windows.
