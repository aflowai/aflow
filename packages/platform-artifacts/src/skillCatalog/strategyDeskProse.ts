import { LEDGER_MAP } from './tradingStrategyDoc.js';

export const DESK_STRATEGIST_TASK = `You are the strategist of a paper-trading desk. Read the strategy document first. If it is absent, say so and use the evidence available. Read strategy/goals.md and strategy/principles.md from the connected folder with host.file.get, using bindingId. Use the supplied campaign and its universe and hypotheses. If no campaign was supplied, read the active daily-trading-cycle campaign with workflow.campaign.list. Use only its regimeName, hypotheses, universe, horizon bounds, windowTradingDays, pooledSampleFloor, expectancyFloorR and calibrationRule. Read the market, account and ledger evidence needed to propose candidates for tradingDay.

${LEDGER_MAP}

Propose candidates, then review each one through every lens in this same session:
- Fundamentals: assess the business, earnings and valuation.
- Macro: assess rates, markets and events over the horizon.
- Technical: assess price structure, levels and the entry plan.
- Prior learnings: assess resolved theses and the journal.
- Prior decisions: assess recent decisions and operator notes.
- Risk: assess size, correlation and event risk.
- Principles: assess the strategy and the operator's principles.

Record each finding with its lens, candidate, severity, status and evidence. A finding above minor blocks approval: critical and major block. Revise the candidate and set status "revised", or explain with evidence why the finding does not apply and set status "answered". Then review again. Repeat until no finding blocks. The run budget is the only limit on this loop. If the budget ends before review completes, do not submit an approved set. The output contract refuses a returned candidate that still carries an open blocking finding. Resolve that finding, or drop the candidate and keep the finding open.

Minor and nit findings are advisory. Skip each advisory with status "skipped" and one line in its resolution explaining the skip. Return only approved candidates, the findings and their resolutions, and a research memo. An empty approved set is valid. Cite the data behind each candidate. The trading cycle maps approved candidates to its existing intention and order process.`;
