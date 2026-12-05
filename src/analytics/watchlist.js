// Watch list engine: predicted alliance scores, Monte Carlo match and standings
// simulation, RP-threshold predictions and per-match impact. Pure apart from one
// hidden input: state.wlCalibrationBeta (set by the backtest). Follow-up: pass it in.

import { state } from '../core/state.js';
import { getTeamIgnoredKeys } from './ignored.js';
import { computeLocalOPR } from './opr.js';

// Merge saved per-event threshold overrides onto game config defaults.
export function getEffectiveThresholds(gameConfig, eventKey) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(`rpThresholds_${eventKey}`) || '{}'); } catch {}
    return (gameConfig?.rpThresholds ?? []).map(rpt => ({
        ...rpt,
        threshold: saved[rpt.rpField] != null ? Number(saved[rpt.rpField]) : rpt.threshold,
    }));
}

// Average OPR across all known teams; used when a team has no OPR.
export function wlEventAvgOPR(tbaMap) {
    const vals = Object.values(tbaMap).map(t => t.opr).filter(v => v != null && v > 0);
    return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : 30;
}

// Standard deviation of an array (sample, N-1 denominator).
export function wlStd(arr) {
    if (arr.length < 2) return Infinity;
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
    return Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / (arr.length - 1));
}

// Compute all fusion intermediate values for one team — shared by predictor and debug tool.
// Returns: { epa, opr, sigmaEpaEst, sigmaEpaGen, sigmaEpa, sigmaOpr, fused, oprWeightPct, hasAdj }
export function wlTeamFusionStats(tn, tbaMap, teamsMap, oprSigmaRel) {
    const tba    = tbaMap[parseInt(tn)];
    const stat   = teamsMap[parseInt(tn)];
    const hasAdj = !!(tba && getTeamIgnoredKeys(tba).length > 0 && tba.adjustedOPR != null);
    const opr    = hasAdj ? tba.adjustedOPR : (tba?.opr ?? null);
    const epa    = stat?.currentEPA ?? null;

    const epaSd       = stat?.epa?.total_points?.sd ?? (epa != null ? 0.15 * Math.abs(epa) : 0);
    const matchCount  = Math.max(1, stat?.matchCount ?? 1);
    const sigmaEpaEst = epaSd / Math.sqrt(matchCount);
    const sigmaEpaGen = epa != null ? 0.12 * Math.abs(epa) : 0;
    const sigmaEpa    = Math.sqrt(sigmaEpaEst ** 2 + sigmaEpaGen ** 2);
    const sigmaOpr    = (isFinite(oprSigmaRel) && opr != null) ? oprSigmaRel * Math.abs(opr) : Infinity;

    let fused, oprWeightPct;
    if (opr == null && epa == null) {
        fused = null; oprWeightPct = null;
    } else if (opr == null || hasAdj) {
        fused = opr ?? epa; oprWeightPct = opr != null ? 100 : 0;
    } else if (epa == null) {
        fused = opr; oprWeightPct = 100;
    } else if (!isFinite(sigmaOpr) || sigmaOpr <= 0) {
        fused = epa; oprWeightPct = 0;
    } else if (sigmaEpa <= 0) {
        fused = opr; oprWeightPct = 100;
    } else {
        const wEpa = 1 / (sigmaEpa ** 2);
        const wOpr = 1 / (sigmaOpr ** 2);
        fused = (wEpa * epa + wOpr * opr) / (wEpa + wOpr);
        oprWeightPct = wOpr / (wEpa + wOpr) * 100;
    }

    return { tn: parseInt(tn), epa, opr, sigmaEpaEst, sigmaEpaGen, sigmaEpa, sigmaOpr, fused, oprWeightPct, hasAdj };
}

// Inverse-variance fusion of EPA and OPR for one team.
// oprSigmaRel: coefficient of variation of OPR predictions derived from event residuals.
//   Infinity (no residuals yet) → weight collapses to zero → pure EPA.
//   As residuals accumulate, OPR earns weight proportional to its precision.
// EPA uncertainty = √(σ_estimation² + σ_generalization²):
//   σ_estimation = epa.sd / √matchCount (shrinks with more historical matches)
//   σ_generalization = 12% of EPA (floor: even perfect estimation leaves event-to-event drift)
// Adjusted OPR (for ignored-match teams) always takes priority.
export function wlPredictedContribution(tn, tbaMap, teamsMap, avg, oprSigmaRel = Infinity) {
    const stats = wlTeamFusionStats(tn, tbaMap, teamsMap, oprSigmaRel);
    return stats.fused ?? avg;
}

export function wlAlliancePredictedScore(teams, tbaMap, teamsMap, avg, oprSigmaRel = Infinity) {
    return (teams ?? []).reduce((s, tn) => s + (wlPredictedContribution(tn, tbaMap, teamsMap, avg, oprSigmaRel) ?? avg), 0);
}

// Box-Muller standard normal sample.
export function wlGaussian() {
    return Math.sqrt(-2 * Math.log(Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

// Gaussian prior σ as a fraction of predicted score, derived from per-team EPA standard deviations.
// Assumes team scoring contributions are independent: σ_alliance = √(σ₁² + σ₂² + σ₃²).
export function wlAllianceSigmaRel(teams, teamsMap, predicted) {
    let sumSq = 0, found = 0;
    for (const tn of (teams ?? [])) {
        const sd = teamsMap[parseInt(tn)]?.epa?.total_points?.sd;
        if (sd != null) { sumSq += sd * sd; found++; }
    }
    if (!found || predicted <= 0) return 0.18;  // flat 18% CV if no EPA SDs available
    return Math.sqrt(sumSq) / predicted;
}

// Blended residual pool: empirical relative residuals + N_PRIOR synthetic Gaussian draws.
// Prior weight = 10 / (empirical_count + 10), shrinking as real data accumulates.
export function wlBuildRelPool(relResiduals, teams, teamsMap, predicted) {
    const N_PRIOR  = 500;
    const sigmaRel = wlAllianceSigmaRel(teams, teamsMap, predicted);
    const prior    = Array.from({ length: N_PRIOR }, () => sigmaRel * wlGaussian());
    return [...relResiduals, ...prior];
}

// Differential pool: empirical margin residuals + Gaussian prior for the predicted margin.
// σ_diff = √(σ_red_abs² + σ_blue_abs²) where σ_x_abs = σ_x_rel × predicted_x.
// Sampling from this pool for win probability captures shared match-level noise (both alliances
// affected by field conditions, refs, etc.), preventing probabilities from reaching 100%/0%.
export function wlBuildDiffPool(diffResiduals, redTeams, blueTeams, teamsMap, redPred, bluePred) {
    const N_PRIOR   = 500;
    const sigmaRed  = wlAllianceSigmaRel(redTeams,  teamsMap, redPred)  * redPred;
    const sigmaBlue = wlAllianceSigmaRel(blueTeams, teamsMap, bluePred) * bluePred;
    const sigmaDiff = Math.sqrt(sigmaRed * sigmaRed + sigmaBlue * sigmaBlue);
    const prior = Array.from({ length: N_PRIOR }, () => sigmaDiff * wlGaussian());
    return [...diffResiduals, ...prior];
}

// Relative residuals: (actualScore − predicted) / predicted, one per alliance per played match.
// Differential residuals: (actualRed − actualBlue) − (predRed − predBlue), in absolute points.
// Uses the same inverse-variance fusion as wlPredictedContribution: oprSigmaRel at match i is
// derived from residuals accumulated *before* match i, keeping predictions self-consistent.
export function wlCollectResiduals(playedMatches, tbaMap, teamsMap) {
    const avg     = wlEventAvgOPR(tbaMap);
    const relRes  = [];
    const diffRes = [];
    for (const m of playedMatches) {
        if ((m.redScore ?? -1) < 0) continue;
        const oprSigmaRel = wlStd(relRes);   // Infinity until ≥2 residuals exist
        const rp = wlAlliancePredictedScore(m.red,  tbaMap, teamsMap, avg, oprSigmaRel);
        const bp = wlAlliancePredictedScore(m.blue, tbaMap, teamsMap, avg, oprSigmaRel);
        if (rp > 0) relRes.push((m.redScore  - rp) / rp);
        if (bp > 0) relRes.push((m.blueScore - bp) / bp);
        diffRes.push((m.redScore - m.blueScore) - (rp - bp));
    }
    return { relResiduals: relRes, diffResiduals: diffRes };
}

// Solve a fuel-specific OPR using computeLocalOPR on component scores instead of total scores.
// Falls back to a reduced team set (only teams seen in fuel matches) when the full matrix is
// underdetermined — e.g. early in an event or when using the debug cutoff control.
export function wlComputeFuelOPR(playedMatches, allTeamNums, scoreComponent, gameConfig) {
    if (!gameConfig?.componentScores) return null;
    const fuelMs = playedMatches.map(m => {
        const rf = gameConfig.componentScores(m.redBreakdown)?.[scoreComponent];
        const bf = gameConfig.componentScores(m.blueBreakdown)?.[scoreComponent];
        return (rf != null && bf != null) ? { ...m, redScore: rf, blueScore: bf } : null;
    }).filter(Boolean);
    if (fuelMs.length < 2) return null;

    let result = computeLocalOPR(fuelMs, allTeamNums);
    if (result) return result;

    // Underdetermined (fewer matches than teams) — retry with only teams seen in fuel matches,
    // then re-expand back to allTeamNums-indexed array so callers stay unchanged.
    const seenNums = [...new Set(
        fuelMs.flatMap(m => [...(m.red ?? []), ...(m.blue ?? [])]).map(t => parseInt(t)).filter(n => !isNaN(n))
    )];
    const reduced = computeLocalOPR(fuelMs, seenNums);
    if (!reduced) return null;
    const full = new Array(allTeamNums.length).fill(0);
    seenNums.forEach((tn, i) => {
        const idx = allTeamNums.indexOf(tn);
        if (idx !== -1) full[idx] = reduced[i];
    });
    return full;
}

// Historical RP achievement rate for an alliance.  Returns max over 3 teams (optimistic).
export function wlHistoricalRPRate(teamNumbers, rpField, playedMatches) {
    const rates = (teamNumbers ?? []).map(tn => {
        const played = playedMatches.filter(m =>
            (m.redScore ?? -1) >= 0 &&
            (m.red?.includes(String(tn)) || m.blue?.includes(String(tn)))
        );
        if (!played.length) return null;
        const hit = played.filter(m => {
            const bd = m.red?.includes(String(tn)) ? m.redBreakdown : m.blueBreakdown;
            return bd?.[rpField];
        });
        return hit.length / played.length;
    }).filter(r => r != null);
    return rates.length ? Math.max(...rates) : 0.5;
}

export function wlSample(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

// Monte Carlo prediction for one unplayed match.
// Returns { redProb, tieProb, blueProb, redPredicted, bluePredicted, rpProbs: {red, blue} }
// Win probability uses differential residuals so shared match-level noise is captured; RP
// probability uses per-alliance relative residuals since RP thresholds are per-alliance.
export function wlSimulateMatch(match, tbaMap, teamsMap, allTeamNums, relResiduals, diffResiduals, gameConfig, effectiveThresholds, playedMatches, fuelOPRCache, N = 500) {
    const avg         = wlEventAvgOPR(tbaMap);
    const oprSigmaRel = wlStd(relResiduals);   // Infinity pre-event → pure EPA until OPR validated
    const redPred     = wlAlliancePredictedScore(match.red,  tbaMap, teamsMap, avg, oprSigmaRel);
    const bluePred    = wlAlliancePredictedScore(match.blue, tbaMap, teamsMap, avg, oprSigmaRel);

    // Differential pool for win probability — models the score margin, not each alliance in isolation.
    const diffPool = wlBuildDiffPool(diffResiduals, match.red, match.blue, teamsMap, redPred, bluePred);
    // Per-alliance pools for RP threshold probability (still need per-alliance score estimates).
    const redPool  = wlBuildRelPool(relResiduals, match.red,  teamsMap, redPred);
    const bluePool = wlBuildRelPool(relResiduals, match.blue, teamsMap, bluePred);

    let redWins = 0, ties = 0;
    const rpRed = {}, rpBlue = {};
    for (const rpt of effectiveThresholds) { rpRed[rpt.rpField] = 0; rpBlue[rpt.rpField] = 0; }

    // Pre-compute predicted fuel per alliance (constant across simulations).
    const fuelPred = {};
    for (const rpt of effectiveThresholds) {
        if (rpt.threshold == null) continue;
        const fuelArr = fuelOPRCache[rpt.scoreComponent];
        // fuelArr is valid only if the OPR solve produced at least one positive value.
        // An all-zeros result (truthy array) occurs when breakdown data is missing/zero —
        // fall through to the EPA fallback in that case.
        const fuelOPRValid = Array.isArray(fuelArr) && fuelArr.some(v => v > 0.5);
        if (fuelOPRValid) {
            // Clip individual team OPR contributions to ≥ 0 — negative OPR is an artifact
            // of the least-squares solve and would wrongly suppress the alliance sum.
            fuelPred[rpt.rpField] = {
                r: (match.red  ?? []).reduce((s, tn) => { const idx = allTeamNums.indexOf(parseInt(tn)); return s + Math.max(0, fuelArr[idx] ?? 0); }, 0),
                b: (match.blue ?? []).reduce((s, tn) => { const idx = allTeamNums.indexOf(parseInt(tn)); return s + Math.max(0, fuelArr[idx] ?? 0); }, 0),
            };
        } else if (rpt.fuelEPAKey) {
            // OPR unavailable or degenerate — sum each team's Statbotics EPA fuel component.
            const epaSum = (tns) => (tns ?? []).reduce((s, tn) =>
                s + Math.max(0, teamsMap[parseInt(tn)]?.epa?.breakdown?.[rpt.fuelEPAKey] ?? 0), 0);
            fuelPred[rpt.rpField] = { r: epaSum(match.red), b: epaSum(match.blue) };
        } else {
            fuelPred[rpt.rpField] = { r: redPred * 0.4, b: bluePred * 0.4 };
        }
    }

    const diffPred = redPred - bluePred;
    for (let i = 0; i < N; i++) {
        const diffSim = diffPred + wlSample(diffPool);
        // Real scores are integers: a simulated margin is a tie when it rounds to 0. (This
        // used to test diffSim > 0 first, so (-1, 0] counted as ties and (0, 1) as red
        // wins -- a one-point window sitting entirely on blue's side.)
        if (Math.abs(diffSim) < 0.5)       ties++;
        else if (diffSim > 0)              redWins++;

        for (const rpt of effectiveThresholds) {
            if (rpt.threshold == null) continue;
            const { r: rf, b: bf } = fuelPred[rpt.rpField];
            const rsim = Math.max(0, rf * (1 + wlSample(redPool)));
            const bsim = Math.max(0, bf * (1 + wlSample(bluePool)));
            if (rsim >= rpt.threshold) rpRed[rpt.rpField]++;
            if (bsim >= rpt.threshold) rpBlue[rpt.rpField]++;
        }
    }

    // Binary RPs use historical rate, not per-trial sampling
    for (const rpt of effectiveThresholds) {
        if (rpt.threshold != null) continue;
        rpRed[rpt.rpField]  = Math.round(wlHistoricalRPRate(match.red,  rpt.rpField, playedMatches) * N);
        rpBlue[rpt.rpField] = Math.round(wlHistoricalRPRate(match.blue, rpt.rpField, playedMatches) * N);
    }

    // Apply linear calibration: p_cal = 0.5 + β(p − 0.5), then renormalize with tieProb intact.
    const β = state.wlCalibrationBeta;
    const rawRed  = redWins / N;
    const rawBlue = (N - redWins - ties) / N;
    const rawTie  = ties / N;
    const calRed  = Math.max(0, 0.5 + β * (rawRed  - 0.5));
    const calBlue = Math.max(0, 0.5 + β * (rawBlue - 0.5));
    const calSum  = calRed + calBlue + rawTie;

    return {
        redProb: calRed / calSum, tieProb: rawTie / calSum, blueProb: calBlue / calSum,
        redPredicted: redPred, bluePredicted: bluePred,
        rpProbs: {
            red:  Object.fromEntries(effectiveThresholds.map(r => [r.rpField, rpRed[r.rpField]  / N])),
            blue: Object.fromEntries(effectiveThresholds.map(r => [r.rpField, rpBlue[r.rpField] / N])),
        },
    };
}

// Sum actual RPs earned from played matches.
export function wlComputeActualRP(playedMatches) {
    const rpMap = {};
    for (const m of playedMatches) {
        if ((m.redScore ?? -1) < 0) continue;
        const rRP = m.redBreakdown?.rp  ?? (m.redScore  > m.blueScore  ? 3 : m.redScore  === m.blueScore  ? 1 : 0);
        const bRP = m.blueBreakdown?.rp ?? (m.blueScore > m.redScore   ? 3 : m.blueScore === m.redScore   ? 1 : 0);
        for (const tn of (m.red  ?? [])) rpMap[String(tn)] = (rpMap[String(tn)] ?? 0) + rRP;
        for (const tn of (m.blue ?? [])) rpMap[String(tn)] = (rpMap[String(tn)] ?? 0) + bRP;
    }
    return rpMap;
}

// Simulate all remaining matches N times. Returns { [teamNumber]: { mean, p10, p90, meanRP } }.
// meanRP is computed analytically (sum of expected values) rather than by sampling, so it is
// stable across recomputes. Rank distribution (mean/p10/p90) still uses Monte Carlo.
export function wlSimulateStandings(baseRP, unplayed, matchPredictions, effectiveThresholds, N = 1000) {
    // Analytical expected RP: deterministic, no sampling variance.
    const analyticalRP = { ...baseRP };
    for (const m of unplayed) {
        const pred = matchPredictions[m.key];
        if (!pred) continue;
        const blueProb   = Math.max(0, 1 - pred.redProb - pred.tieProb);
        const rExpWin    = 3 * pred.redProb + pred.tieProb;
        const bExpWin    = 3 * blueProb     + pred.tieProb;
        const rExpBonus  = effectiveThresholds.reduce((s, rpt) => s + (pred.rpProbs.red[rpt.rpField]  ?? 0), 0);
        const bExpBonus  = effectiveThresholds.reduce((s, rpt) => s + (pred.rpProbs.blue[rpt.rpField] ?? 0), 0);
        for (const tn of (m.red  ?? [])) analyticalRP[String(tn)] = (analyticalRP[String(tn)] ?? 0) + rExpWin + rExpBonus;
        for (const tn of (m.blue ?? [])) analyticalRP[String(tn)] = (analyticalRP[String(tn)] ?? 0) + bExpWin + bExpBonus;
    }

    // Monte Carlo for rank distribution only.
    const rankSamples = {};
    for (let i = 0; i < N; i++) {
        const simRP = { ...baseRP };
        for (const m of unplayed) {
            const pred = matchPredictions[m.key];
            if (!pred) continue;
            const r = Math.random();
            let rRP, bRP;
            if      (r < pred.redProb)                     { rRP = 3; bRP = 0; }
            else if (r < pred.redProb + pred.tieProb)      { rRP = 1; bRP = 1; }
            else                                            { rRP = 0; bRP = 3; }
            for (const rpt of effectiveThresholds) {
                if (Math.random() < (pred.rpProbs.red[rpt.rpField]  ?? 0)) rRP++;
                if (Math.random() < (pred.rpProbs.blue[rpt.rpField] ?? 0)) bRP++;
            }
            for (const tn of (m.red  ?? [])) simRP[String(tn)] = (simRP[String(tn)] ?? 0) + rRP;
            for (const tn of (m.blue ?? [])) simRP[String(tn)] = (simRP[String(tn)] ?? 0) + bRP;
        }
        Object.entries(simRP).sort((a, b) => b[1] - a[1]).forEach(([tn], idx) => {
            (rankSamples[tn] = rankSamples[tn] ?? []).push(idx + 1);
        });
    }
    return Object.fromEntries(Object.keys(analyticalRP).map(tn => {
        const rs = (rankSamples[tn] ?? []).sort((a, b) => a - b);
        return [tn, {
            mean:   rs.length ? +(rs.reduce((s, r) => s + r, 0) / rs.length).toFixed(1) : null,
            p10:    rs[Math.floor(rs.length * 0.10)] ?? null,
            p90:    rs[Math.floor(rs.length * 0.90)] ?? null,
            meanRP: +analyticalRP[tn].toFixed(1),
        }];
    }));
}

// Estimate how much a single match outcome shifts the focused team's projected rank.
// Runs two fixed-outcome simulations (red wins / blue wins) and returns the larger delta.
// How much one unplayed match matters to focusedTN: the larger rank swing (vs the
// baseline mean rank) between "red wins" and "blue wins", with every other match
// simulated. Ties are deliberately NOT one of the outcomes: they are rare (~0.4% of
// simulated 2026 outcomes), and as a max-over-outcomes metric a tie -- which can be the
// most extreme case for a team outside the match, since all six robots get +1 RP --
// would let a 1-in-250 event set the number. It would also cost 50% more simulation.
// (runFixed(0) still simulates a forced tie if a caller ever wants it.)
export function wlComputeImpact(focusedTN, baselineMean, matchKey, unplayed, matchPredictions, baseRP, effectiveThresholds, N = 500) {
    const runFixed = (forceRed) => {
        const sums = [];
        for (let i = 0; i < N; i++) {
            const simRP = { ...baseRP };
            for (const m of unplayed) {
                const pred = matchPredictions[m.key];
                if (!pred) continue;
                let rRP, bRP;
                if (m.key === matchKey) {
                    if (forceRed > 0)       { rRP = 3; bRP = 0; }
                    else if (forceRed === 0){ rRP = 1; bRP = 1; }
                    else                    { rRP = 0; bRP = 3; }
                } else {
                    const r = Math.random();
                    if      (r < pred.redProb)                    { rRP = 3; bRP = 0; }
                    else if (r < pred.redProb + pred.tieProb)     { rRP = 1; bRP = 1; }
                    else                                           { rRP = 0; bRP = 3; }
                }
                for (const rpt of effectiveThresholds) {
                    if (Math.random() < (pred.rpProbs.red[rpt.rpField]  ?? 0)) rRP++;
                    if (Math.random() < (pred.rpProbs.blue[rpt.rpField] ?? 0)) bRP++;
                }
                for (const tn of (m.red  ?? [])) simRP[String(tn)] = (simRP[String(tn)] ?? 0) + rRP;
                for (const tn of (m.blue ?? [])) simRP[String(tn)] = (simRP[String(tn)] ?? 0) + bRP;
            }
            const ranked = Object.entries(simRP).sort((a, b) => b[1] - a[1]);
            const idx = ranked.findIndex(([tn]) => tn === String(focusedTN));
            sums.push(idx >= 0 ? idx + 1 : ranked.length + 1);
        }
        return sums.reduce((s, r) => s + r, 0) / sums.length;
    };
    const redMean  = runFixed(1);
    const blueMean = runFixed(-1);
    return {
        impact: Math.max(Math.abs(baselineMean - redMean), Math.abs(baselineMean - blueMean)),
        rankIfRedWins:  redMean,
        rankIfBlueWins: blueMean,
    };
}
