/**
 * demoPatients.js — worked examples for demonstrating the tool
 * ---------------------------------------------------------------------------
 * PURE MODULE. No React, no DOM, no network.
 *
 * Sano asks for about fifty fields. That is right for a consultation and
 * impossible in a demonstration: nobody watches someone type a lipid panel.
 * These records fill the form in one click so the conversation can be about
 * what the tool concludes rather than about data entry.
 *
 * ── these are not real people ─────────────────────────────────────────────
 * Every record here is invented, and each is named so that it cannot be
 * mistaken for a patient: "EXAMPLE —" leads the name, and the UI shows a
 * standing banner for as long as example data is loaded. That matters more
 * than it sounds. This tool is used in a real clinic, and a demonstration
 * record sitting in a half-finished form at the start of a consultation is
 * exactly the kind of thing that gets mistaken for the person in the chair.
 *
 * ── the values are clinically coherent, not decorative ────────────────────
 * Picking plausible-looking numbers at random produces patients who cannot
 * exist: a normal HbA1c beside a diabetic glucose, an LDL that does not fit
 * the total cholesterol and HDL. Anyone clinical watching the demonstration
 * notices immediately, and the tool's credibility goes with it. So each
 * record is internally consistent:
 *   - total cholesterol is close to LDL + HDL + (triglycerides / 2.2)
 *   - ApoB tracks LDL
 *   - HOMA-IR is computed from that record's own glucose and insulin
 *   - BMI is computed from that record's own weight and height
 *   - HbA1c and fasting glucose tell the same story
 *   - the CBC and chemistry support the phenotypic age the record produces
 *
 * Both records carry all nine PhenoAge inputs, because the biological age is
 * the thing most worth showing.
 */

export const DEMO_VERSION = "1.0.0";

/** Marks a record as an example. The UI keys its banner off this. */
export const DEMO_FLAG = "__demo";

const demoPatient = (id, label, summary, record) => ({
  id, label, summary,
  build: () => JSON.parse(JSON.stringify({ ...record, [DEMO_FLAG]: id })),
});

export const DEMO_PATIENTS = [

  // ───────────────────────────────────────────────────────────────────────
  demoPatient(
    "executive-male",
    "Male, 54 — the typical KAFD presentation",
    "Feels well, works long hours. Lipids and glycaemia drifting, sleep short, " +
    "blood pressure borderline. Nothing acute; plenty to act on.",
    {
      patient: {
        name: "EXAMPLE — Male Executive, 54",
        age: "54",
        sex: "Male",
        chiefGoal: "Longevity & Prevention",
        targetPhilosophy: "Guideline-based",
      },
      history: {
        conditions:  "Borderline hypertension, noted at two previous visits. No diagnosed diabetes.",
        medications: "None currently.",
        supplements: "Occasional vitamin D in winter.",
        allergies:   "None known.",
        familyHx:    "Father: myocardial infarction at 58. Mother: type 2 diabetes from age 62.",
        femaleRepro: "",
        sleepApneaScreen: "Yes",
      },
      labs: {
        // Lipids: TC 6.1 ~= LDL 3.9 + HDL 1.0 + TG 2.6/2.2 (1.18) = 6.08
        ldl: "3.9", hdl: "1.0", tc: "6.1", tg: "2.6",
        apoB: "118",       // tracks the raised LDL
        lpa: "38",
        hsCRP: "3.4",      // raised, fits the central adiposity
        homocys: "11",
        // Glycaemia: impaired fasting glucose with a matching HbA1c
        glucose: "6.1", insulin: "14", homaIR: "3.8", hba1c: "5.9",
        // HOMA-IR check: 6.1 * 14 / 22.5 = 3.80
        tsh: "2.1", ft3: "4.6", ft4: "14", dheas: "4.8", cortisol: "410", shbg: "28",
        testTotal: "12.1", testFree: "238",
        vitD: "41", b12: "320", ferritin: "190",
        creatinine: "88", alt: "38", ast: "29", albumin: "42", alp: "88",
        // A mildly inflammatory blood count, which is what central obesity
        // with impaired fasting glucose actually looks like. The pristine CBC
        // this record started with contradicted its own clinical picture and
        // made the phenotypic age come out at exactly the chronological age.
        wbc: "8.1", lymphPct: "24", mcv: "92", rdw: "14.2",
      },
      prevent: {
        enabled: true,
        pAge: "54", pSex: "Male", pTC: "6.1", pHDL: "1.0", pSBP: "138",
        pBPtx: "No", pDM: "No", pSmoke: "No", pEGFR: "86", pBMI: "29.4",
      },
      enhancers: {},
      lifestyle: {
        sleepHrs: "5.5", sleepQ: "Fair", stress: "4",
        exDays: "1", exType: "Occasional treadmill", exMin: "30",
        smoking: "Never", alcohol: "0", diet: "Mixed", water: "1.5",
      },
      body: {
        // BMI check: 93 / 1.78^2 = 29.4
        weight: "93", height: "178", bmi: "29.4",
        bodyFat: "28", muscle: "33", visceral: "13", waist: "104",
        sbp: "138", dbp: "88", hr: "74",
        vo2max: "31", grip: "41",
      },
    }
  ),

  // ───────────────────────────────────────────────────────────────────────
  demoPatient(
    "optimised-female",
    "Female, 49 — already well optimised",
    "Trains consistently, sleeps well, perimenopausal. Shows what the tool says " +
    "when there is little to fix: confirmation rather than invented problems.",
    {
      patient: {
        name: "EXAMPLE — Female Executive, 49",
        age: "49",
        sex: "Female",
        chiefGoal: "Longevity & Prevention",
        targetPhilosophy: "Optimal",
      },
      history: {
        conditions:  "None.",
        medications: "None.",
        supplements: "Vitamin D, omega-3, magnesium.",
        allergies:   "Penicillin — rash.",
        familyHx:    "Mother: osteoporosis. No premature cardiovascular disease.",
        femaleRepro: "Perimenopausal. Cycles irregular over the past year.",
        sleepApneaScreen: "No",
      },
      labs: {
        // TC 4.7 ~= LDL 2.5 + HDL 1.7 + TG 1.0/2.2 (0.45) = 4.65
        ldl: "2.5", hdl: "1.7", tc: "4.7", tg: "1.0",
        apoB: "74", lpa: "18", hsCRP: "0.9", homocys: "8",
        glucose: "4.9", insulin: "5", homaIR: "1.1", hba1c: "5.2",
        // HOMA-IR check: 4.9 * 5 / 22.5 = 1.09
        tsh: "1.6", ft3: "5.1", ft4: "16", dheas: "5.9", cortisol: "350", shbg: "62",
        estradiol: "140", progesterone: "1.8", lh: "16", fsh: "24", prolactin: "240",
        vitD: "92", b12: "480", ferritin: "68",
        creatinine: "71", alt: "18", ast: "19", albumin: "45", alp: "64",
        // Very good rather than textbook-perfect. The near-optimal values
        // this started with produced a phenotypic age 14 years below
        // chronological, which strains belief in front of a clinical audience.
        wbc: "5.6", lymphPct: "33", mcv: "90", rdw: "12.9",
      },
      prevent: {
        enabled: true,
        pAge: "49", pSex: "Female", pTC: "4.7", pHDL: "1.7", pSBP: "112",
        pBPtx: "No", pDM: "No", pSmoke: "No", pEGFR: "98", pBMI: "22.5",
      },
      enhancers: {},
      lifestyle: {
        sleepHrs: "7.5", sleepQ: "Good", stress: "2",
        exDays: "5", exType: "Resistance training and zone 2", exMin: "50",
        smoking: "Never", alcohol: "1", diet: "Mediterranean", water: "2.5",
      },
      body: {
        // BMI check: 61 / 1.65^2 = 22.4
        weight: "61", height: "165", bmi: "22.4",
        bodyFat: "24", muscle: "26", visceral: "4", waist: "72",
        sbp: "112", dbp: "70", hr: "58",
        vo2max: "44", grip: "32",
      },
    }
  ),
];

export function getDemoPatient(id) {
  return DEMO_PATIENTS.find(p => p.id === id) || null;
}

/** True when a record came from here. Drives the banner. */
export function isDemoRecord(form) {
  return !!(form && form[DEMO_FLAG]);
}

/**
 * Does this record hold anything a clinician typed?
 * Used to warn before an example overwrites real work. Only the measurement
 * sections count: blank() ships defaults for sex, goal, sleep quality and so
 * on, and treating those as entered data would make the warning fire every
 * time and train the user to dismiss it.
 */
export function hasEnteredData(form) {
  if (!form) return false;
  if (form.patient && (form.patient.name || form.patient.age)) return true;
  for (const section of ["labs", "body"]) {
    const values = Object.values(form[section] || {});
    if (values.some(v => v !== "" && v !== undefined && v !== null)) return true;
  }
  const h = form.history || {};
  return ["conditions", "medications", "supplements", "allergies", "familyHx"]
    .some(k => h[k] && String(h[k]).trim() !== "");
}
