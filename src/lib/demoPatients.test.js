/**
 * demoPatients.test.js
 * ---------------------------------------------------------------------------
 * Two things are being protected here.
 *
 * SAFETY. This tool is used in a real clinic. An example record that is not
 * obviously an example is the kind of thing that gets mistaken for the person
 * in the chair, or filed, or sent on. So every record must carry its marking
 * in the data itself, not only in the interface that happens to be rendering
 * it at the time.
 *
 * CREDIBILITY. The examples are shown to clinicians. A record whose numbers
 * contradict each other — an HbA1c that does not match its glucose, an LDL
 * that does not fit the total cholesterol — is noticed immediately, and the
 * tool's credibility goes with it. The coherence checks below are the ones a
 * clinician would do by eye.
 */

import { describe, test, expect } from "./testing/harness.js";
import { DEMO_PATIENTS, DEMO_FLAG, getDemoPatient, isDemoRecord, hasEnteredData, DEMO_VERSION } from "./demoPatients.js";
import { blank, LAB_GROUPS, BODY_FIELDS, LIFESTYLE_FIELDS } from "./schema.js";
import {
  calcPhenoAge, calcPREVENT, getImplausibleLabs, phenoAgeEligible, computeCompleteness,
} from "./algorithms/index.js";
import { fieldKeysForSex } from "./eval/pipeline.js";

const num = (v) => parseFloat(v);

describe("every example is unmistakably an example", () => {
  for (const demo of DEMO_PATIENTS) {
    test(`${demo.id} is flagged in the record itself`, () => {
      // The flag travels with the data, so the report, the PDF and the
      // filename can all key off it. A banner that only one screen knows
      // about is a banner the printed copy does not carry.
      const record = demo.build();
      expect(record[DEMO_FLAG]).toBe(demo.id);
      expect(isDemoRecord(record)).toBe(true);
    });

    test(`${demo.id} names itself as an example`, () => {
      expect(demo.build().patient.name).toMatch(/^EXAMPLE/);
    });
  }

  test("a real record is never mistaken for an example", () => {
    expect(isDemoRecord(blank())).toBe(false);
    expect(isDemoRecord(null)).toBe(false);
    expect(isDemoRecord({})).toBe(false);
  });
});

describe("the examples are clinically coherent", () => {
  // The checks a clinician does by eye. A record that fails one of these
  // describes a patient who cannot exist.
  for (const demo of DEMO_PATIENTS) {
    const f = demo.build();
    const L = f.labs, B = f.body;

    test(`${demo.id}: total cholesterol fits LDL, HDL and triglycerides`, () => {
      // Friedewald in SI: TC = LDL + HDL + TG/2.2
      const computed = num(L.ldl) + num(L.hdl) + num(L.tg) / 2.2;
      expect(Math.abs(computed - num(L.tc))).toBeLessThan(0.2);
    });

    test(`${demo.id}: HOMA-IR fits its own glucose and insulin`, () => {
      const computed = num(L.glucose) * num(L.insulin) / 22.5;
      expect(Math.abs(computed - num(L.homaIR))).toBeLessThan(0.2);
    });

    test(`${demo.id}: BMI fits its own weight and height`, () => {
      const computed = num(B.weight) / Math.pow(num(B.height) / 100, 2);
      expect(Math.abs(computed - num(B.bmi))).toBeLessThan(0.2);
    });

    test(`${demo.id}: ApoB moves with LDL-C`, () => {
      // Not a formula, a sanity bound: a high LDL with a low ApoB, or the
      // reverse, is a record that contradicts itself.
      const ratio = num(L.apoB) / num(L.ldl);
      expect(ratio).toBeGreaterThan(20);
      expect(ratio).toBeLessThan(45);
    });

    test(`${demo.id}: HbA1c and fasting glucose tell the same story`, () => {
      const diabeticGlucose = num(L.glucose) >= 7.0;
      const diabeticA1c = num(L.hba1c) >= 6.5;
      expect(diabeticGlucose).toBe(diabeticA1c);
      const normalGlucose = num(L.glucose) < 5.6;
      const normalA1c = num(L.hba1c) < 5.7;
      expect(normalGlucose).toBe(normalA1c);
    });

    test(`${demo.id}: no value is outside physiological range`, () => {
      // An example that trips the quarantine would demonstrate the wrong
      // thing entirely.
      expect(getImplausibleLabs(L)).toHaveLength(0);
    });
  }
});

describe("the examples exercise the whole tool", () => {
  for (const demo of DEMO_PATIENTS) {
    const f = demo.build();

    test(`${demo.id} produces a phenotypic age`, () => {
      // The biological age is the thing most worth showing, so every example
      // carries all nine Levine inputs.
      expect(phenoAgeEligible(f.labs)).toBe(true);
      const pa = calcPhenoAge(f.labs, f.patient.age);
      expect(pa).not.toBeNull();
      expect(num(pa.phenoAge)).toBeGreaterThan(18);
      expect(num(pa.phenoAge)).toBeLessThan(100);
    });

    test(`${demo.id} produces a PREVENT score`, () => {
      const pv = calcPREVENT(f.prevent, "SI");
      expect(pv).not.toBeNull();
      expect(num(pv.risk)).toBeGreaterThan(0);
    });

    test(`${demo.id} leaves no domain empty`, () => {
      const c = computeCompleteness(f, fieldKeysForSex(f.patient.sex));
      expect(c.pct).toBeGreaterThanOrEqual(90);
    });

    test(`${demo.id} uses only keys the schema declares`, () => {
      // A typo'd key would silently never render, and the example would show
      // a gap the tool does not actually have.
      const labKeys = new Set(LAB_GROUPS.flatMap(g => g.analytes.map(a => a.key)));
      for (const k of Object.keys(f.labs)) expect(labKeys.has(k)).toBe(true);
      const bodyKeys = new Set(BODY_FIELDS.map(x => x.key));
      for (const k of Object.keys(f.body)) expect(bodyKeys.has(k)).toBe(true);
      const lifeKeys = new Set(LIFESTYLE_FIELDS.map(x => x.key));
      for (const k of Object.keys(f.lifestyle)) expect(lifeKeys.has(k)).toBe(true);
    });

    test(`${demo.id} uses sex-appropriate hormone panels`, () => {
      const male = ["testTotal", "testFree"];
      const female = ["estradiol", "progesterone", "lh", "fsh", "prolactin"];
      const wrong = f.patient.sex === "Male" ? female : male;
      for (const k of wrong) expect(f.labs[k]).toBeUndefined();
    });
  }

  test("the two examples show different conclusions", () => {
    // One optimised, one with work to do. Two examples that both come back
    // clean would demonstrate nothing.
    const [a, b] = DEMO_PATIENTS.map(d => {
      const f = d.build();
      return num(calcPhenoAge(f.labs, f.patient.age).delta);
    });
    expect(Math.abs(a - b)).toBeGreaterThan(5);
  });
});

describe("loading an example cannot quietly destroy real work", () => {
  test("an untouched form counts as empty", () => {
    // blank() ships defaults for sex, goal, sleep quality and diet. Counting
    // those as entered data would make the overwrite warning fire every time,
    // which trains the user to click through it.
    expect(hasEnteredData(blank())).toBe(false);
  });

  test("a typed name or age counts as data", () => {
    const withName = blank(); withName.patient.name = "Real Patient";
    expect(hasEnteredData(withName)).toBe(true);
    const withAge = blank(); withAge.patient.age = "47";
    expect(hasEnteredData(withAge)).toBe(true);
  });

  test("a single lab or measurement counts as data", () => {
    const withLab = blank(); withLab.labs.ldl = "3.1";
    expect(hasEnteredData(withLab)).toBe(true);
    const withBody = blank(); withBody.body.sbp = "130";
    expect(hasEnteredData(withBody)).toBe(true);
  });

  test("typed history counts as data", () => {
    const withHx = blank(); withHx.history.conditions = "Hypertension";
    expect(hasEnteredData(withHx)).toBe(true);
  });

  test("an example record itself counts as data", () => {
    for (const demo of DEMO_PATIENTS) expect(hasEnteredData(demo.build())).toBe(true);
  });

  test("handles a missing record without throwing", () => {
    expect(hasEnteredData(null)).toBe(false);
    expect(hasEnteredData(undefined)).toBe(false);
  });
});

describe("build() hands back a fresh copy each time", () => {
  test("editing a loaded example cannot corrupt the stored one", () => {
    const demo = DEMO_PATIENTS[0];
    const first = demo.build();
    first.labs.ldl = "99";
    first.patient.name = "edited";
    const second = demo.build();
    expect(second.labs.ldl).not.toBe("99");
    expect(second.patient.name).toMatch(/^EXAMPLE/);
  });
});

describe("lookup and versioning", () => {
  test("getDemoPatient finds by id and returns null otherwise", () => {
    expect(getDemoPatient(DEMO_PATIENTS[0].id).id).toBe(DEMO_PATIENTS[0].id);
    expect(getDemoPatient("no-such-patient")).toBeNull();
  });

  test("ids are unique and every example is described", () => {
    const ids = DEMO_PATIENTS.map(d => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of DEMO_PATIENTS) {
      expect(d.label.length).toBeGreaterThan(5);
      expect(d.summary.length).toBeGreaterThan(30);
    }
  });

  test("the module is versioned", () => {
    expect(DEMO_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
