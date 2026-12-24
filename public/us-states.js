// State income tax for the US tax estimate: brackets, standard deductions and personal exemptions for each state and
// DC, for tax year 2026. Generated from research into each state's revenue department figures (cross-checked with the
// Tax Foundation's 2026 table, which several states changed after it was published), then the rules that don't fit
// the plain shape are added by hand at the bottom. An estimate: state credits, add-backs and local taxes are left out
// unless noted.
//
// Each state: type ('none' | 'flat' | 'progressive'), brackets by filing status (single, married_joint and, where
// different, head_of_household and married_separate; others use single), std (standard deduction), exemption
// (personal exemption per filer and per dependent; kind 'credit' when it comes off tax instead of income), base
// ('federal_taxable' when the state starts from federal taxable income; otherwise federal AGI), note (shown under the
// estimate), business (a note on taxes for self-employed people besides income tax).
const B = (pairs) => pairs.map(([upTo, rate]) => ({ upTo: upTo ?? Infinity, rate }));

export const STATE_TAX = {
  2026: {
    AK: { type: 'none' },
    AL: { type: 'progressive', brackets: { single: B([[500, 0.02], [3000, 0.04], [null, 0.05]]), married_joint: B([[1000, 0.02], [6000, 0.04], [null, 0.05]]) }, std: { single: 3000, married_joint: 8500, head_of_household: 5200, married_separate: 4250 }, exemption: { single: 1500, married_joint: 3000, head_of_household: 3000, dependent: 1000, kind: 'deduction' } },
    AR: { type: 'progressive', brackets: { single: B([[5599, 0], [11199, 0.02], [15999, 0.03], [26399, 0.034], [null, 0.037]]) }, std: { single: 2470, married_joint: 4940, head_of_household: 2470 }, exemption: { single: 29, married_joint: 58, head_of_household: 29, dependent: 29, kind: 'credit' } },
    AZ: { type: 'flat', brackets: { single: B([[null, 0.025]]) }, std: { single: 16100, married_joint: 32200, head_of_household: 24150, married_separate: 16100 } },
    CA: { type: 'progressive', brackets: { single: B([[11456, 0.01], [27157, 0.02], [42861, 0.04], [59498, 0.06], [75197, 0.08], [384109, 0.093], [460927, 0.103], [768213, 0.113], [null, 0.123]]), married_joint: B([[22912, 0.01], [54314, 0.02], [85722, 0.04], [118996, 0.06], [150394, 0.08], [768218, 0.093], [921854, 0.103], [1536426, 0.113], [null, 0.123]]), head_of_household: B([[22927, 0.01], [54316, 0.02], [70018, 0.04], [86654, 0.06], [102356, 0.08], [522385, 0.093], [626864, 0.103], [1044771, 0.113], [null, 0.123]]) }, std: { single: 5900, married_joint: 11800, head_of_household: 11800, married_separate: 5900 }, exemption: { single: 158, married_joint: 316, head_of_household: 158, dependent: 491, kind: 'credit' } },
    CO: { type: 'flat', brackets: { single: B([[null, 0.044]]) }, std: { single: 16100, married_joint: 32200, head_of_household: 24150 }, base: 'federal_taxable' },
    CT: { type: 'progressive', brackets: { single: B([[10000, 0.02], [50000, 0.045], [100000, 0.055], [200000, 0.06], [250000, 0.065], [500000, 0.069], [null, 0.0699]]), married_joint: B([[20000, 0.02], [100000, 0.045], [200000, 0.055], [400000, 0.06], [500000, 0.065], [1000000, 0.069], [null, 0.0699]]), head_of_household: B([[16000, 0.02], [80000, 0.045], [160000, 0.055], [320000, 0.06], [400000, 0.065], [800000, 0.069], [null, 0.0699]]) }, exemption: { single: 15000, married_joint: 24000, head_of_household: 19000, married_separate: 12000, dependent: 0, kind: 'deduction' } },
    DC: { type: 'progressive', brackets: { single: B([[10000, 0.04], [40000, 0.06], [60000, 0.065], [250000, 0.085], [500000, 0.0925], [1000000, 0.0975], [null, 0.1075]]) }, std: { single: 15000, married_joint: 30000, head_of_household: 22500, married_separate: 15000 } },
    DE: { type: 'progressive', brackets: { single: B([[2000, 0], [5000, 0.022], [10000, 0.039], [20000, 0.048], [25000, 0.052], [60000, 0.0555], [null, 0.066]]) }, std: { single: 3250, married_joint: 6500, head_of_household: 3250, married_separate: 3250 }, exemption: { single: 110, married_joint: 220, head_of_household: 110, dependent: 110, kind: 'credit' } },
    FL: { type: 'none' },
    GA: { type: 'flat', brackets: { single: B([[null, 0.0499]]) }, std: { single: 12000, married_joint: 24000, head_of_household: 12000, married_separate: 12000 }, exemption: { dependent: 4000, kind: 'deduction' } },
    HI: { type: 'progressive', brackets: { single: B([[9600, 0.014], [14400, 0.032], [19200, 0.055], [24000, 0.064], [36000, 0.068], [48000, 0.072], [125000, 0.076], [175000, 0.079], [225000, 0.0825], [275000, 0.09], [325000, 0.1], [null, 0.11]]), married_joint: B([[19200, 0.014], [28800, 0.032], [38400, 0.055], [48000, 0.064], [72000, 0.068], [96000, 0.072], [250000, 0.076], [350000, 0.079], [450000, 0.0825], [550000, 0.09], [650000, 0.1], [null, 0.11]]), head_of_household: B([[14400, 0.014], [21600, 0.032], [28800, 0.055], [36000, 0.064], [54000, 0.068], [72000, 0.072], [187500, 0.076], [262500, 0.079], [337500, 0.0825], [412500, 0.09], [487500, 0.1], [null, 0.11]]) }, std: { single: 8000, married_joint: 16000, head_of_household: 12000, married_separate: 8000 }, exemption: { single: 1144, married_joint: 2288, head_of_household: 1144, dependent: 1144, kind: 'deduction' } },
    IA: { type: 'flat', brackets: { single: B([[null, 0.038]]) }, std: { single: 16100, married_joint: 32200, head_of_household: 24150 }, exemption: { single: 40, married_joint: 80, head_of_household: 40, dependent: 40, kind: 'credit' }, base: 'federal_taxable' },
    ID: { type: 'flat', brackets: { single: B([[4811, 0], [null, 0.053]]), married_joint: B([[9622, 0], [null, 0.053]]), head_of_household: B([[9622, 0], [null, 0.053]]) }, std: { single: 16100, married_joint: 32200, head_of_household: 24150 } },
    IL: { type: 'flat', brackets: { single: B([[null, 0.0495]]) }, exemption: { single: 2925, married_joint: 5850, head_of_household: 2925, dependent: 2925, kind: 'deduction' } },
    IN: { type: 'flat', brackets: { single: B([[null, 0.0295]]) }, exemption: { single: 1000, married_joint: 2000, head_of_household: 1000, dependent: 1000, kind: 'deduction' } },
    KS: { type: 'progressive', brackets: { single: B([[23000, 0.052], [null, 0.0558]]), married_joint: B([[46000, 0.052], [null, 0.0558]]) }, std: { single: 3605, married_joint: 8240, head_of_household: 6180, married_separate: 4120 }, exemption: { single: 9160, married_joint: 18320, head_of_household: 11480, dependent: 2320, kind: 'deduction' } },
    KY: { type: 'flat', brackets: { single: B([[null, 0.035]]) }, std: { single: 3360, married_joint: 3360, head_of_household: 3360 } },
    LA: { type: 'flat', brackets: { single: B([[null, 0.03]]) }, std: { single: 12875, married_joint: 25750, head_of_household: 25750, married_separate: 12875 } },
    MA: { type: 'flat', brackets: { single: B([[null, 0.05]]) }, exemption: { single: 4400, married_joint: 8800, head_of_household: 6800, dependent: 1000, kind: 'deduction' } },
    MD: { type: 'progressive', brackets: { single: B([[1000, 0.02], [2000, 0.03], [3000, 0.04], [100000, 0.0475], [125000, 0.05], [150000, 0.0525], [250000, 0.055], [500000, 0.0575], [1000000, 0.0625], [null, 0.065]]), married_joint: B([[1000, 0.02], [2000, 0.03], [3000, 0.04], [150000, 0.0475], [175000, 0.05], [225000, 0.0525], [300000, 0.055], [600000, 0.0575], [1200000, 0.0625], [null, 0.065]]), head_of_household: B([[1000, 0.02], [2000, 0.03], [3000, 0.04], [150000, 0.0475], [175000, 0.05], [225000, 0.0525], [300000, 0.055], [600000, 0.0575], [1200000, 0.0625], [null, 0.065]]) }, std: { single: 3350, married_joint: 6700, head_of_household: 6700, married_separate: 3350 }, exemption: { single: 3200, married_joint: 6400, head_of_household: 3200, dependent: 3200, kind: 'deduction' } },
    ME: { type: 'progressive', brackets: { single: B([[27400, 0.058], [64850, 0.0675], [null, 0.0715]]), married_joint: B([[54850, 0.058], [129750, 0.0675], [null, 0.0715]]), head_of_household: B([[41100, 0.058], [97300, 0.0675], [null, 0.0715]]) } },
    MI: { type: 'flat', brackets: { single: B([[null, 0.0425]]) }, exemption: { single: 5900, married_joint: 11800, head_of_household: 5900, dependent: 5900, kind: 'deduction' } },
    MN: { type: 'progressive', brackets: { single: B([[33310, 0.0535], [109430, 0.068], [203150, 0.0785], [null, 0.0985]]), married_joint: B([[48700, 0.0535], [193480, 0.068], [337930, 0.0785], [null, 0.0985]]), head_of_household: B([[41010, 0.0535], [164800, 0.068], [270060, 0.0785], [null, 0.0985]]), married_separate: B([[24350, 0.0535], [96740, 0.068], [168965, 0.0785], [null, 0.0985]]) }, std: { single: 15300, married_joint: 30600, head_of_household: 23000, married_separate: 15300 }, exemption: { dependent: 5300, kind: 'deduction' } },
    MO: { type: 'progressive', brackets: { single: B([[1348, 0], [2696, 0.02], [4044, 0.025], [5392, 0.03], [6740, 0.035], [8088, 0.04], [9436, 0.045], [null, 0.047]]) }, std: { single: 16100, married_joint: 32200, head_of_household: 24150 } },
    MS: { type: 'flat', brackets: { single: B([[10000, 0], [null, 0.04]]) }, std: { single: 2300, married_joint: 4600, head_of_household: 3400, married_separate: 2300 }, exemption: { single: 6000, married_joint: 12000, head_of_household: 8000, dependent: 1500, kind: 'deduction' } },
    MT: { type: 'progressive', brackets: { single: B([[47500, 0.047], [null, 0.0565]]), married_joint: B([[95000, 0.047], [null, 0.0565]]), head_of_household: B([[71250, 0.047], [null, 0.0565]]) }, base: 'federal_taxable' },
    NC: { type: 'flat', brackets: { single: B([[null, 0.0399]]), married_joint: B([[null, 0.0399]]) }, std: { single: 12750, married_joint: 25500, head_of_household: 19125 } },
    ND: { type: 'progressive', brackets: { single: B([[49575, 0], [250400, 0.0195], [null, 0.025]]), married_joint: B([[82800, 0], [304850, 0.0195], [null, 0.025]]), head_of_household: B([[66400, 0], [277600, 0.0195], [null, 0.025]]), married_separate: B([[41400, 0], [152425, 0.0195], [null, 0.025]]) }, base: 'federal_taxable' },
    NE: { type: 'progressive', brackets: { single: B([[4130, 0.0246], [24760, 0.0351], [null, 0.0455]]), married_joint: B([[8250, 0.0246], [49530, 0.0351], [null, 0.0455]]), head_of_household: B([[7700, 0.0246], [39620, 0.0351], [null, 0.0455]]) }, std: { single: 8850, married_joint: 17700, head_of_household: 12950 }, exemption: { single: 176, married_joint: 352, dependent: 176, kind: 'credit' } },
    NH: { type: 'none' },
    NJ: { type: 'progressive', brackets: { single: B([[20000, 0.014], [35000, 0.0175], [40000, 0.035], [75000, 0.05525], [500000, 0.0637], [1000000, 0.0897], [null, 0.1075]]), married_joint: B([[20000, 0.014], [50000, 0.0175], [70000, 0.0245], [80000, 0.035], [150000, 0.05525], [500000, 0.0637], [1000000, 0.0897], [null, 0.1075]]), head_of_household: B([[20000, 0.014], [50000, 0.0175], [70000, 0.0245], [80000, 0.035], [150000, 0.05525], [500000, 0.0637], [1000000, 0.0897], [null, 0.1075]]) }, exemption: { single: 1000, married_joint: 2000, dependent: 1500, kind: 'deduction' } },
    NM: { type: 'progressive', brackets: { single: B([[5500, 0.015], [16500, 0.032], [33500, 0.043], [66500, 0.047], [210000, 0.049], [null, 0.059]]), married_joint: B([[8000, 0.015], [25000, 0.032], [50000, 0.043], [100000, 0.047], [315000, 0.049], [null, 0.059]]), head_of_household: B([[8000, 0.015], [25000, 0.032], [50000, 0.043], [100000, 0.047], [315000, 0.049], [null, 0.059]]), married_separate: B([[4000, 0.015], [12500, 0.032], [25000, 0.043], [50000, 0.047], [157500, 0.049], [null, 0.059]]) }, std: { single: 16100, married_joint: 32200, head_of_household: 24150 }, exemption: { single: 0, married_joint: 0, dependent: 4000, kind: 'deduction' } },
    NV: { type: 'none' },
    NY: { type: 'progressive', brackets: { single: B([[8500, 0.039], [11700, 0.044], [13900, 0.0515], [80650, 0.054], [215400, 0.059], [1077550, 0.0685], [5000000, 0.0965], [25000000, 0.103], [null, 0.109]]), married_joint: B([[17150, 0.039], [23600, 0.044], [27900, 0.0515], [161550, 0.054], [323200, 0.059], [2155350, 0.0685], [5000000, 0.0965], [25000000, 0.103], [null, 0.109]]), head_of_household: B([[12800, 0.039], [17650, 0.044], [20900, 0.0515], [107650, 0.054], [269300, 0.059], [1616450, 0.0685], [5000000, 0.0965], [25000000, 0.103], [null, 0.109]]) }, std: { single: 8000, married_joint: 16050, head_of_household: 11200 }, exemption: { single: 0, married_joint: 0, dependent: 1000, kind: 'deduction' } },
    OH: { type: 'progressive', brackets: { single: B([[26050, 0], [null, 0.0275]]), married_joint: B([[26050, 0], [null, 0.0275]]) } },
    OK: { type: 'progressive', brackets: { single: B([[3750, 0], [4900, 0.025], [7200, 0.035], [null, 0.045]]), married_joint: B([[7500, 0], [9800, 0.025], [14400, 0.035], [null, 0.045]]), head_of_household: B([[7500, 0], [9800, 0.025], [14400, 0.035], [null, 0.045]]) }, std: { single: 6350, married_joint: 12700, head_of_household: 9350 }, exemption: { single: 1000, married_joint: 2000, dependent: 1000, kind: 'deduction' } },
    OR: { type: 'progressive', brackets: { single: B([[4550, 0.0475], [11400, 0.0675], [125000, 0.0875], [null, 0.099]]), married_joint: B([[9100, 0.0475], [22800, 0.0675], [250000, 0.0875], [null, 0.099]]), head_of_household: B([[9100, 0.0475], [22800, 0.0675], [250000, 0.0875], [null, 0.099]]) }, std: { single: 2910, married_joint: 5820, head_of_household: 4685 }, exemption: { single: 263, married_joint: 526, dependent: 263, kind: 'credit' } },
    PA: { type: 'flat', brackets: { single: B([[null, 0.0307]]), married_joint: B([[null, 0.0307]]) } },
    RI: { type: 'progressive', brackets: { single: B([[82050, 0.0375], [186450, 0.0475], [null, 0.0599]]), married_joint: B([[82050, 0.0375], [186450, 0.0475], [null, 0.0599]]) } },
    SC: { type: 'progressive', brackets: { single: B([[30000, 0.0199], [null, 0.0521]]), married_joint: B([[30000, 0.0199], [null, 0.0521]]) } },
    SD: { type: 'none' },
    TN: { type: 'none' },
    TX: { type: 'none' },
    UT: { type: 'flat', brackets: { single: B([[null, 0.0445]]), married_joint: B([[null, 0.0445]]) } },
    VA: { type: 'progressive', brackets: { single: B([[3000, 0.02], [5000, 0.03], [17000, 0.05], [null, 0.0575]]), married_joint: B([[3000, 0.02], [5000, 0.03], [17000, 0.05], [null, 0.0575]]) }, std: { single: 8750, married_joint: 17500, head_of_household: 8750 }, exemption: { single: 930, married_joint: 1860, dependent: 930, kind: 'deduction' } },
    VT: { type: 'progressive', brackets: { single: B([[50750, 0.0335], [122850, 0.066], [256300, 0.076], [null, 0.0875]]), married_joint: B([[84700, 0.0335], [204750, 0.066], [312050, 0.076], [null, 0.0875]]), head_of_household: B([[67950, 0.0335], [175500, 0.066], [284150, 0.076], [null, 0.0875]]), married_separate: B([[42350, 0.0335], [102375, 0.066], [156025, 0.076], [null, 0.0875]]) }, std: { single: 7850, married_joint: 15700, head_of_household: 11800 }, exemption: { single: 5400, married_joint: 10800, dependent: 5400, kind: 'deduction' } },
    WA: { type: 'none' },
    WI: { type: 'progressive', brackets: { single: B([[15110, 0.035], [51950, 0.044], [332720, 0.053], [null, 0.0765]]), married_joint: B([[20150, 0.035], [69260, 0.044], [443630, 0.053], [null, 0.0765]]), married_separate: B([[10075, 0.035], [34630, 0.044], [221815, 0.053], [null, 0.0765]]) }, std: { single: 13960, married_joint: 25840, head_of_household: 18030 }, exemption: { single: 700, married_joint: 1400, dependent: 700, kind: 'deduction' } },
    WV: { type: 'progressive', brackets: { single: B([[10000, 0.0211], [25000, 0.0281], [40000, 0.0316], [60000, 0.0422], [null, 0.0458]]), married_joint: B([[10000, 0.0211], [25000, 0.0281], [40000, 0.0316], [60000, 0.0422], [null, 0.0458]]), married_separate: B([[5000, 0.0211], [12500, 0.0281], [20000, 0.0316], [30000, 0.0422], [null, 0.0458]]) }, exemption: { single: 2000, married_joint: 4000, dependent: 2000, kind: 'deduction' } },
    WY: { type: 'none' },
  },
};

const S = STATE_TAX[2026];
// New York recapture tables: the first worksheet [top of its bracket, flat rate], then [over, up to, recapture base,
// incremental benefit] for each higher bracket (published figures, including the single $567)
const NY_RECAPTURE = {
  married_joint: { first: [161550, 0.054], rows: [[161550, 323200, 333, 807], [323200, 2155350, 1140, 3071], [2155350, 5000000, 4211, 60350], [5000000, Infinity, 64561, 32500]] },
  single: { first: [215400, 0.059], rows: [[215400, 1077550, 567, 2047], [1077550, 5000000, 2614, 30172], [5000000, Infinity, 32786, 32500]] },
  head_of_household: { first: [269300, 0.059], rows: [[269300, 1616450, 787, 2559], [1616450, 5000000, 3346, 45260], [5000000, Infinity, 48606, 32500]] },
};
const over = (x, at) => Math.max(0, x - at);
// Alabama (Form 40 booklet; the 2025 chart and tiers, unchanged by any 2026 act): the standard deduction steps down
// with AGI to a minimum, the dependent exemption is $1,000 / $500 / $300 by AGI, and federal income tax paid
// (after credits, not SE tax) comes off in full.
const AL_STD = { single: [3000, 26000, 500, 25, 2500], married_joint: [8500, 26000, 500, 175, 5000], married_separate: [4250, 13000, 250, 88, 2500], head_of_household: [5200, 26000, 500, 135, 2500] };
Object.assign(S.AL, {
  form: 'Alabama Form 40', std: null,
  adjust: (ctx) => {
    const [max, start, step, amt, min] = AL_STD[ctx.status] || AL_STD.single;
    const std = ctx.agi < start ? max : Math.max(min, max - (Math.floor((ctx.agi - start) / step) + 1) * amt);
    const perDep = ctx.agi <= 50000 ? 1000 : ctx.agi <= 100000 ? 500 : 300;
    return std + perDep * (ctx.dependents || 0) + ctx.federalTax;
  },
  note: 'Alabama: federal income tax paid comes off Alabama income. Some cities charge an occupational tax on wages and business profit: add it as the local rate in Settings.',
});
S.AL.exemption.dependent = 0;   // counted in adjust, by income
Object.assign(S.AR, {
  form: 'Arkansas AR1000F',
  // income of $97,601 and over: 2% on the first $4,700 and 3.7% above (between $94,701 and $97,600 it phases in)
  altBrackets: (t, status, progressive) => (t >= 97601 ? progressive(t, B([[4700, 0.02], [null, 0.037]])) : null),
});
// Arizona: $125 a child under 17 and $25 for other dependents (Laws 2026 ch.140), 5% less for every $1,000 of
// federal AGI over $200,000 ($400,000 joint). The standard deduction follows the federal one.
Object.assign(S.AZ, {
  form: 'Arizona Form 140',
  credits: (ctx) => {
    const over = ctx.agi - (ctx.status === 'married_joint' ? 400000 : 200000);
    const keep = over < 0 ? 1 : Math.max(0, 1 - 0.05 * Math.ceil(over / 1000));
    return (125 * (ctx.children || 0) + 25 * (ctx.otherDeps || 0)) * keep;
  },
});
// California: exemption credits ($158 each person, $491 each dependent) drop by $6 for every $2,500 ($1,250 married
// filing separately) of federal AGI over the threshold. 2026 thresholds: the 2025 ones raised by FTB's 3.4% inflation
// figure (the method reproduces 2025 from 2024 exactly); FTB publishes its own late in December.
const CA_FROM = { single: 260778, married_separate: 260778, married_joint: 521561, head_of_household: 391173 };
Object.assign(S.CA, {
  form: 'California Form 540',
  surtax: (t) => over(t, 1000000) * 0.01,
  credits: (ctx) => {
    const n = ctx.status === 'married_joint' ? 2 : 1, deps = ctx.dependents || 0;
    const cut = ctx.agi <= CA_FROM[ctx.status] ? 0 : 6 * Math.ceil((ctx.agi - CA_FROM[ctx.status]) / (ctx.status === 'married_separate' ? 1250 : 2500));
    return Math.max(0, (158 - cut) * n) + Math.max(0, (491 - cut) * deps);
  },
  note: 'California: includes the 1% Mental Health Services Tax over $1 million.',
});
Object.assign(S.CO, { form: 'Colorado DR 0104' });
// Connecticut (2026 Form CT-1040 TCS, unchanged from 2025): tax = (Table B on taxable income + Table C 2% phase-out
// add-back + Table D recapture) × (1 − Table E personal credit), with taxable income = AGI − the Table A exemption.
const steps = (agi, start, stepAgi, stepAmt, cap) => (agi <= start ? 0 : Math.min(cap, stepAmt * Math.ceil((agi - start) / stepAgi)));
const CT = {
  A: { single: [15000, 30000], married_joint: [24000, 48000], married_separate: [12000, 24000], head_of_household: [19000, 38000] },
  C: { single: [56500, 5000, 25, 250], married_joint: [100500, 5000, 50, 500], married_separate: [50250, 2500, 25, 250], head_of_household: [78500, 4000, 40, 400] },
  D: {
    single: [[105000, 5000, 25, 250], [200000, 5000, 90, 2700], [500000, 5000, 50, 450]],
    married_joint: [[210000, 10000, 50, 500], [400000, 10000, 180, 5400], [1000000, 10000, 100, 900]],
    head_of_household: [[168000, 8000, 40, 400], [320000, 8000, 140, 4200], [800000, 8000, 80, 720]],
  },
  // Table E: [AGI up to, credit share]; above the last row, none
  E: {
    single: [[18800, 0.75], [19300, 0.7], [19800, 0.65], [20300, 0.6], [20800, 0.55], [21300, 0.5], [21800, 0.45], [22300, 0.4], [25000, 0.35], [25500, 0.3], [26000, 0.25], [26500, 0.2], [31300, 0.15], [31800, 0.14], [32300, 0.13], [32800, 0.12], [33300, 0.11], [60000, 0.1], [60500, 0.09], [61000, 0.08], [61500, 0.07], [62000, 0.06], [62500, 0.05], [63000, 0.04], [63500, 0.03], [64000, 0.02], [64500, 0.01]],
    married_joint: [[30000, 0.75], [30500, 0.7], [31000, 0.65], [31500, 0.6], [32000, 0.55], [32500, 0.5], [33000, 0.45], [33500, 0.4], [40000, 0.35], [40500, 0.3], [41000, 0.25], [41500, 0.2], [50000, 0.15], [50500, 0.14], [51000, 0.13], [51500, 0.12], [52000, 0.11], [96000, 0.1], [96500, 0.09], [97000, 0.08], [97500, 0.07], [98000, 0.06], [98500, 0.05], [99000, 0.04], [99500, 0.03], [100000, 0.02], [100500, 0.01]],
    married_separate: [[15000, 0.75], [15500, 0.7], [16000, 0.65], [16500, 0.6], [17000, 0.55], [17500, 0.5], [18000, 0.45], [18500, 0.4], [20000, 0.35], [20500, 0.3], [21000, 0.25], [21500, 0.2], [25000, 0.15], [25500, 0.14], [26000, 0.13], [26500, 0.12], [27000, 0.11], [48000, 0.1], [48500, 0.09], [49000, 0.08], [49500, 0.07], [50000, 0.06], [50500, 0.05], [51000, 0.04], [51500, 0.03], [52000, 0.02], [52500, 0.01]],
    head_of_household: [[24000, 0.75], [24500, 0.7], [25000, 0.65], [25500, 0.6], [26000, 0.55], [26500, 0.5], [27000, 0.45], [27500, 0.4], [34000, 0.35], [34500, 0.3], [35000, 0.25], [35500, 0.2], [44000, 0.15], [44500, 0.14], [45000, 0.13], [45500, 0.12], [46000, 0.11], [74000, 0.1], [74500, 0.09], [75000, 0.08], [75500, 0.07], [76000, 0.06], [76500, 0.05], [77000, 0.04], [77500, 0.03], [78000, 0.02], [78500, 0.01]],
  },
};
Object.assign(S.CT, {
  form: 'Connecticut CT-1040',
  custom: (ctx, progressive) => {
    const st = ctx.status, agi = ctx.agi;
    const [exMax, exFrom] = CT.A[st];
    const exemption = agi <= exFrom ? exMax : Math.max(0, exMax - 1000 * Math.ceil((agi - exFrom) / 1000));
    const ti = Math.max(0, agi - exemption);
    const b = progressive(ti, S.CT.brackets[st] || S.CT.brackets.single);
    const c = steps(agi, ...CT.C[st]);
    const d = (CT.D[st] || CT.D.single).reduce((a, ph) => a + steps(agi, ...ph), 0);
    const e = agi <= exMax ? 0 : (CT.E[st].find(([upTo]) => agi <= upTo) || [0, 0])[1];
    return (b + c + d) * (1 - e);
  },
});
Object.assign(S.DC, {
  form: 'DC Form D-40',
  // Unincorporated Business Franchise Tax: 8.25% of net profit after a 30% allowance for the owner's work and a $5,000
  // exemption, on businesses with more than $12,000 of gross income; from 2026 it's credited against DC income tax.
  surtax: (t, status, ctx, dcTax) => { const ubft = 0.0825 * Math.max(0, Math.max(0, ctx.net) * 0.7 - 5000); return Math.max(0, ubft - dcTax); },
  note: 'DC: includes the part of the Unincorporated Business Franchise Tax (8.25% of profit after a 30% owner allowance and a $5,000 exemption) that the new credit against DC income tax doesn\'t cover.',
  business: 'DC: unincorporated businesses with more than $12,000 of gross income file the Unincorporated Business Franchise Tax (Form D-30) as well as the income tax return.',
});
Object.assign(S.DE, { form: 'Delaware Form 200-01', business: 'Delaware: Wilmington residents and businesses also pay its 1.25% earned income tax (add it as a local rate in Settings).' });
Object.assign(S.GA, { form: 'Georgia Form 500' });
Object.assign(S.HI, { form: 'Hawaii Form N-11', business: 'Hawaii: the General Excise Tax (4%, 4.5% on Oahu, Kauai and Hawaii Island) is due on gross business receipts, separate from income tax.' });
Object.assign(S.IA, { form: 'Iowa IA 1040' });
Object.assign(S.ID, { form: 'Idaho Form 40' });
Object.assign(S.IL, { form: 'Illinois IL-1040' });
Object.assign(S.IN, { form: 'Indiana IT-40', note: 'Indiana: every county adds its own income tax (about 0.5% to 3%). Add your county\'s rate as the local rate in Settings.' });
Object.assign(S.KS, { form: 'Kansas K-40' });
Object.assign(S.KY, { form: 'Kentucky Form 740', note: 'Kentucky: many cities and counties charge an occupational license tax on wages and business profit (Louisville about 2.2%, Lexington 2.25%). Add it as the local rate in Settings.' });
Object.assign(S.LA, { form: 'Louisiana IT-540' });
Object.assign(S.MA, { form: 'Massachusetts Form 1', surtax: (t) => over(t, 1107750) * 0.04, note: 'Massachusetts: includes the 4% surtax on income over $1,107,750.' });
Object.assign(S.MD, { form: 'Maryland Form 502', note: 'Maryland: counties and Baltimore City add 2.25% to 3.30% on Maryland taxable income. Add your county\'s rate as the local rate in Settings.' });
// Maine (2026 Revenue Services figures): the standard deduction and the $5,300 exemption each shrink to nothing
// across an income band; the dependent credit ($300, refundable) loses $20 per $500 over a threshold. Children under
// 6 get $600; ages aren't asked here, so $300 is used for all.
const ME = {
  std: { single: [15700, 102250, 75000], married_separate: [15700, 102250, 75000], head_of_household: [23550, 153400, 112500], married_joint: [31400, 204550, 150000] },
  ex: { single: [341000, 125000], head_of_household: [375050, 125000], married_joint: [409150, 125000], married_separate: [204575, 62500] },
  dep: { single: 100000, head_of_household: 125000, married_joint: 150000, married_separate: 75000 },
  sur: { single: 1000000, married_separate: 750000, married_joint: 1500000, head_of_household: 1500000 },
};
const fade = (amount, agi, start, width) => amount * (1 - Math.min(1, Math.max(0, agi - start) / width));
Object.assign(S.ME, {
  form: 'Maine Form 1040ME',
  adjust: (ctx, people) => fade(ME.std[ctx.status][0], ctx.agi, ME.std[ctx.status][1], ME.std[ctx.status][2]) + fade(5300 * people, ctx.agi, ...ME.ex[ctx.status]),
  surtax: (t, status, ctx) => over(t, ME.sur[status]) * 0.02 - Math.max(0, 300 * (ctx.dependents || 0) - 20 * Math.ceil(Math.max(0, ctx.agi - ME.dep[status]) / 500)),
  note: 'Maine: includes the 2% surcharge over $1 million ($1.5 million joint). The dependent credit is $600 for children under 6; $300 is used here for every dependent.',
});
Object.assign(S.MI, { form: 'Michigan MI-1040', note: 'Michigan: 24 cities add an income tax (Detroit 2.4%, most others 1%). Add it as the local rate in Settings.' });
Object.assign(S.MN, { form: 'Minnesota Form M1' });
// Missouri (2026 MO-1040 instructions): a share of federal income tax (after credits, not SE tax) comes off, by
// Missouri AGI: 35% up to $25,000, 25% to $50,000, 15% to $100,000, 5% to $125,000, none above; at most $5,000
// ($10,000 married filing combined).
Object.assign(S.MO, {
  form: 'Missouri Form MO-1040',
  adjust: (ctx) => {
    const a = ctx.agi, pct = a <= 25000 ? 0.35 : a <= 50000 ? 0.25 : a <= 100000 ? 0.15 : a <= 125000 ? 0.05 : 0;
    return Math.min(ctx.status === 'married_joint' ? 10000 : 5000, ctx.federalTax * pct);
  },
  note: 'Missouri: Kansas City and St. Louis add a 1% earnings tax: add it as the local rate in Settings.',
});
Object.assign(S.MS, { form: 'Mississippi Form 80-105' });
Object.assign(S.MT, { form: 'Montana Form 2' });
Object.assign(S.NC, { form: 'North Carolina Form D-400' });
Object.assign(S.ND, { form: 'North Dakota Form ND-1' });
Object.assign(S.NE, { form: 'Nebraska Form 1040N' });
Object.assign(S.NH, { business: 'New Hampshire: no tax on wages or self-employment income, but sole proprietors with gross business income over the filing threshold (about $109,000) owe the 7.5% Business Profits Tax.' });
// New Jersey and Pennsylvania start from gross income, not federal AGI: NJ allows the self-employed health insurance
// deduction but not half of SE tax or a SEP; PA allows none of the three. Adding them back gives their base.
Object.assign(S.NJ, { form: 'New Jersey NJ-1040', adjust: (ctx) => -((ctx.seHalf || 0) + (ctx.sep || 0)) });
Object.assign(S.NM, { form: 'New Mexico PIT-1' });
Object.assign(S.NY, {
  form: 'New York IT-201',
  // the tax benefit recapture (2026 IT-201 instructions, Tax computation worksheets 1 to 16): above $107,650 of NY AGI
  // the lower brackets' benefit is taken back, phased in over $50,000 bands; over $25 million it's 10.9% of all of it
  recapture: (tax, ti, status, ctx) => {
    const agi = ctx.agi;
    if (agi <= 107650) return tax;
    if (agi > 25000000) return ti * 0.109;
    const W = NY_RECAPTURE[status === 'married_joint' ? 'married_joint' : status === 'head_of_household' ? 'head_of_household' : 'single'];
    if (ti <= W.first[0]) {
      const flat = ti * W.first[1];
      return agi >= 157650 ? flat : tax + (flat - tax) * Math.round(((agi - 107650) / 50000) * 10000) / 10000;
    }
    const row = W.rows.find(([lo, hi]) => ti > lo && ti <= hi) || W.rows.at(-1);
    return tax + row[2] + row[3] * Math.round((Math.min(agi - row[0], 50000) / 50000) * 10000) / 10000;
  },
  note: 'New York City residents: add the city tax (about 3.1% to 3.9%) as the local rate in Settings.',
  business: 'New York: in New York City the Unincorporated Business Tax (4%) applies once business income passes $95,000, with a credit that covers it fully when it\'s $3,400 or less. In the MTA district, the commuter transportation tax applies to self-employment earnings over $150,000.',
});
Object.assign(S.OH, {
  form: 'Ohio IT 1040',
  // the business income deduction: the first $250,000 of business income is free of Ohio tax ($125,000 married
  // filing separately); business income above that is taxed at a flat 3%. Nonbusiness income over $26,050 pays $332
  // plus 2.75% of the excess.
  // exemptions for each person and dependent, by income ($500,000 and over: none, from 2026)
  adjust: (ctx, people) => Math.max(0, ctx.net) + (ctx.agi <= 40000 ? 2400 : ctx.agi <= 80000 ? 2150 : ctx.agi < 500000 ? 1900 : 0) * (people + (ctx.dependents || 0)),
  surtax: (t, status, ctx) => (t > 26050 ? 332 : 0) + 0.03 * Math.max(0, Math.max(0, ctx.net) - (status === 'married_separate' ? 125000 : 250000)),
  note: 'Ohio: the first $250,000 of business income is free of Ohio income tax (above that it\'s 3%), so most self-employed people owe little state tax. City and school district income taxes still apply (often 1% to 2.5%): add yours as the local rate in Settings.',
});
Object.assign(S.OK, { form: 'Oklahoma Form 511' });
Object.assign(S.OR, { form: 'Oregon Form OR-40', note: 'Oregon: Portland Metro (1% over $128,000 single) and Multnomah County (1.5% over $125,000) add their own taxes, and the TriMet transit tax applies to self-employment earnings. Add them as a local rate in Settings if they apply.' });
Object.assign(S.PA, { form: 'Pennsylvania PA-40', adjust: (ctx) => -((ctx.seHalf || 0) + (ctx.sep || 0) + (ctx.healthIns || 0)), note: 'Pennsylvania: local earned income tax applies to business profit too (usually 1%; Pittsburgh 3%, Philadelphia about 3.7%). Add yours as the local rate in Settings.' });
// Rhode Island: the $11,200 / $22,400 / $16,800 standard deduction and $5,250 exemptions drop to 80%, 60%, 40%,
// 20%, then nothing, for each $7,450 (or part) of income over $261,000, for every filing status.
Object.assign(S.RI, {
  form: 'Rhode Island RI-1040',
  adjust: (ctx, people) => {
    const over = ctx.agi - 261000, keep = over <= 0 ? 1 : Math.max(0, 1 - 0.2 * Math.ceil(over / 7450));
    const std = { single: 11200, married_separate: 11200, head_of_household: 16800, married_joint: 22400 }[ctx.status];
    return (std + 5250 * (people + (ctx.dependents || 0))) * keep;
  },
});
Object.assign(S.SC, {
  form: 'South Carolina SC1040',
  // the SC Income Adjusted Deduction (Act 110 of 2026) replaces the federal deductions and phases out with income
  std: null,
  adjust: (ctx) => {
    const [full, from, span] = ctx.status === 'married_joint' ? [30000, 80000, 110000] : ctx.status === 'head_of_household' ? [22500, 60000, 82500] : [15000, 40000, 55000];
    const cut = Math.min(full, Math.floor((full * Math.max(0, ctx.agi - from) / span) / 10) * 10);   // rounded down to $10
    return full - cut + 5040 * (ctx.dependents || 0);   // plus the $5,040 dependent exemption
  },
});
Object.assign(S.UT, {
  form: 'Utah TC-40',
  // the taxpayer tax credit: 6% of the federal standard deduction plus $2,167 a dependent, less 1.3% of Utah taxable
  // income over the threshold (2026 amounts from the statute's inflation formula, which gives the published 2024 and
  // 2025 amounts exactly)
  recapture: (tax, t, status, ctx) => {
    const std = { single: 16100, married_joint: 32200, head_of_household: 24150, married_separate: 16100 }[status];
    const from = { single: 18696, married_joint: 37392, head_of_household: 28045, married_separate: 18696 }[status];
    const credit = Math.max(0, 0.06 * (std + 2167 * (ctx.dependents || 0)) - 0.013 * Math.max(0, t - from));
    return Math.max(0, tax - credit);
  },
});
Object.assign(S.VA, { form: 'Virginia Form 760' });
// Vermont: above $150,000 of AGI the tax is at least 3% of AGI; plus the 0.11% child care contribution on
// self-employment income
Object.assign(S.VT, {
  form: 'Vermont Form IN-111',
  surtax: (t, status, ctx, taxSoFar) => (ctx.agi > 150000 ? Math.max(0, 0.03 * ctx.agi - taxSoFar) : 0) + 0.0011 * Math.max(0, ctx.net),
  note: 'Vermont: includes the 0.11% child care contribution on self-employment income.',
});
Object.assign(S.WA, { business: 'Washington: no income tax, but the B&O tax is due on gross receipts (1.5% for most services). The small business credit covers it fully up to about $128,000 a year of receipts.' });
Object.assign(S.WI, { form: 'Wisconsin Form 1' });
Object.assign(S.WV, { form: 'West Virginia IT-140' });
Object.assign(S.TN, { business: 'Tennessee: no income tax, but the business tax on gross receipts applies to sole proprietors with $100,000 or more of receipts in a city or county.' });
