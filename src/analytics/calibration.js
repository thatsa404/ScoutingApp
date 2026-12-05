// Statistics for the prediction backtest: normal CDF, chi-squared p-values,
// Spiegelhalter and Hosmer-Lemeshow calibration tests, Wilson intervals. Pure.

// Standard normal CDF (Abramowitz & Stegun 26.2.17, accurate to ~7 decimal places)
export function btNormalCDF(z) {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const d = 0.3989423 * Math.exp(-z * z / 2);
    const p = 1 - d * t * (0.3193815 + t * (-0.3565638 + t * (1.7814779 + t * (-1.8212560 + t * 1.3302744))));
    return z >= 0 ? p : 1 - p;
}

export function btP2(z) { return 2 * (1 - btNormalCDF(Math.abs(z))); }

// Chi-squared upper-tail p-value, P(X >= chi2) for X ~ chi2(df).
// Whole-number df (always the case here: Hosmer-Lemeshow uses groups - 2, which can be 1)
// uses the exact closed forms:
//   even df: e^(-x/2) * sum_{i < df/2} (x/2)^i / i!
//   odd df:  2(1 - Phi(sqrt x)) + 2 phi(sqrt x) * sum_{i=1}^{(df-1)/2} sqrt(x)^(2i-1) / (1*3*...*(2i-1))
// Terms are built from the e^(-x/2) factor up, so large chi2 underflows to 0 instead of
// overflowing. Other df fall back to the Wilson-Hilferty approximation (good for df >= 3);
// it used to be used for every df, giving e.g. 0.047 instead of 0.05 at df = 1.
export function btChi2P(chi2, df) {
    if (chi2 <= 0 || df < 1) return 1;
    if (Number.isInteger(df)) {
        const half = chi2 / 2;
        let term, sum;
        if (df % 2 === 0) {
            term = Math.exp(-half);
            sum = term;
            for (let i = 1; i < df / 2; i++) { term *= half / i; sum += term; }
        } else {
            const s = Math.sqrt(chi2);
            sum = btP2(s);
            term = 2 * Math.exp(-half) / Math.sqrt(2 * Math.PI) * s;   // i = 1
            for (let i = 1; i <= (df - 1) / 2; i++) {
                sum += term;
                term *= chi2 / (2 * i + 1);
            }
        }
        return Math.min(1, Math.max(0, sum));
    }
    const z = (Math.pow(chi2 / df, 1 / 3) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df));
    return 1 - btNormalCDF(z);
}

// Spiegelhalter (1986) Z-test — tests calibration without binning.
// Z = Σ(y_i − p_i)(1 − 2p_i) / √(Σ p_i(1−p_i)(1−2p_i)²)
// Z > 0: overconfident (probs too extreme). Z < 0: underconfident (probs too conservative).
// H0: Z ~ N(0,1). High p-value = no significant miscalibration.
export function btSpiegelhalter(results) {
    let num = 0, denom = 0;
    for (const { p, won } of results) {
        const y = won ? 1 : 0;
        num   += (y - p) * (1 - 2 * p);
        denom += p * (1 - p) * (1 - 2 * p) ** 2;
    }
    if (denom <= 0) return { z: 0, p: 1 };
    const z = num / Math.sqrt(denom);
    return { z, p: btP2(z) };
}

// Hosmer-Lemeshow C-statistic (bin-based chi-squared calibration test).
// C = Σ_k (O_k − E_k)² / (n_k · p̄_k · (1 − p̄_k)),  C ~ χ²(bins_used − 2)
// E_k = sum of predicted p_i in bin k (not just midpoint × count).
export function btHosmerLemeshow(bins) {
    let C = 0, used = 0;
    for (const b of bins) {
        if (b.count < 1) continue;
        const Ek = b.predicted;     // sum of p_i, i.e. expected wins in bin
        const pk = Ek / b.count;
        if (pk <= 0 || pk >= 1) continue;
        C += (b.actual - Ek) ** 2 / (b.count * pk * (1 - pk));
        used++;
    }
    const df = Math.max(1, used - 2);
    return { C, df, p: btChi2P(C, df) };
}

// Wilson score 95% confidence interval for a proportion.
export function btWilson(k, n) {
    if (n === 0) return [0, 1];
    const z = 1.96, p = k / n;
    const denom = 1 + z * z / n;
    const center = (p + z * z / (2 * n)) / denom;
    const margin = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom;
    return [Math.max(0, center - margin), Math.min(1, center + margin)];
}
