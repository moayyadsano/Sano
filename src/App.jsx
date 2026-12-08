import { useState, useMemo } from "react";

// ─── Design tokens ────────────────────────────────────────────────────────────
const C = {
  bg:"#F5F2EC", surface:"#FDFBF8", border:"#E2DDD5", borderDk:"#C9C2B6",
  ink:"#1A1916", inkMid:"#5A554D", inkLight:"#9A9489",
  accent:"#1E3A2F", accentMid:"#2D5441", accentLt:"#4A7C65",
  gold:"#8B6914", goldLt:"#B8913A", red:"#8B2020", amber:"#8B5E14", green:"#1A5C35",
  warn:"#7A4F00",
};


// PREVENT returns a semantic severity; the colour mapping is a UI concern.
const PREVENT_COLOR = {
  low:          C.green,
  borderline:   C.gold,
  intermediate: C.amber,
  high:         C.red,
};
const preventColor = (r) => (r && PREVENT_COLOR[r.severity]) || C.inkMid;

/**
 * Shown when a section of the report came back in a shape the parser could
 * not read. Three empty cards are indistinguishable from "nothing to
 * recommend", which is a dangerous thing for a clinical tool to imply. The
 * model's own words are shown so the clinician can judge them, clearly
 * marked as unformatted rather than presented as a finished section.
 */
function UnreadableSection({ text, what, truncated }) {
  if (!text) return null;
  return (
    <div className="card" style={{background:"#FFF8EC",border:`1px solid #F0DDB5`}}>
      <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.gold,marginBottom:8}}>
        {truncated ? `${what} was cut off` : `${what} could not be formatted`}
      </div>
      <p style={{fontSize:12,color:C.inkMid,lineHeight:1.6,marginBottom:10}}>
        {truncated
          ? "The analysis ran out of room before it finished this section, so it was never written. What was produced is shown below. Regenerate to try again — the result varies, and a shorter answer usually completes."
          : "The analysis returned content for this section but not in the expected structure, so it is shown below as written. Review it before using it, and regenerate if it looks incomplete."}
      </p>
      <pre style={{whiteSpace:"pre-wrap",fontSize:12,lineHeight:1.65,color:C.ink,fontFamily:"'DM Mono',monospace",background:C.surface,border:`1px solid ${C.border}`,borderRadius:6,padding:"12px 14px",margin:0}}>{text}</pre>
    </div>
  );
}

// PhenoAge returns a semantic severity; younger reads positive, older reads as
// something to look into. The colour mapping is a UI concern, as with PREVENT.
const PHENOAGE_COLOR = {
  "much-younger": C.green,
  younger:        C.green,
  aligned:        C.inkMid,
  older:          C.amber,
  "much-older":   C.red,
};
const phenoColor = (r) => (r && PHENOAGE_COLOR[r.severity]) || C.inkMid;


// Set by the most recent askAI call. Read immediately after awaiting it.
let lastCallTruncated = false;

async function askAI(systemPrompt, userMsg) {
  // The standing rules go in `system`, the task in `prompt`. They used to be
  // concatenated into one user turn, which let the rulebook's description of a
  // full clinical report override the request for a single section: the model
  // returned a whole markdown report and the action, nutrition, exercise and
  // supplement sections all parsed to nothing.
  let res, rawText, data;
  try {
    res = await fetch("/api/claude", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ system: systemPrompt, prompt: userMsg }),
    });
  } catch(e) { throw new Error("Fetch failed: " + e.message); }
  try { rawText = await res.text(); } catch(e) { throw new Error("Read failed: " + e.message); }
  try { data = JSON.parse(rawText); } catch(e) { throw new Error("Status " + res.status + " non-JSON: " + rawText.slice(0,200)); }
  if (!res.ok) throw new Error("API " + res.status + ": " + rawText.slice(0,300));
  if (!data.text) throw new Error("Bad shape: " + rawText.slice(0,300));
  // A truncated completion is marked so the report can say "cut off" rather
  // than "badly formatted" - two very different things to a clinician.
  lastCallTruncated = !!data.truncated;
  return data.text;
}
function parseLines(text) {
  const result = {};
  text.split("\n").forEach(function(line) {
    const idx = line.indexOf(":");
    if (idx === -1) return;
    const key = line.slice(0, idx).trim().replace(/\s+/g, "_").toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key && val) result[key] = val;
  });
  return result;
}

// ─── AI prompt imports ───────────────────────────────────────────────────────
// Prompts live in src/lib/prompts/ — edit them there, not here.
// This keeps AI instructions versioned and testable independently of the UI.
import {
  SYS,
  buildOverviewPrompt,
  buildFindingsPrompt,
  buildActionPrompt,
  buildExerciseSupplementsPrompt,
  PROMPT_BUNDLE_VERSION,
} from "./lib/prompts/index.js";
import {
  parseOverview,
  parseFindings,
  parseTargets,
  parseActionPlan,
  parseNutrition,
  parseExercise,
  parseSupplements,
  parseFollowUp,
  PARSER_VERSION,
} from "./lib/parser.js";
// ─── Deterministic algorithms ────────────────────────────────────────────────
// Pure, React-free, unit-tested. See src/lib/algorithms/.
// ─── Patient-record schema and AI context ────────────────────────────────────
// Both are pure, React-free modules so the evaluation harness can drive the
// same pipeline the UI drives. See src/lib/schema.js and src/lib/context.js.
import {
  STEPS, LAB_GROUPS, PREVENT_BASE, RISK_ENHANCERS,
  LIFESTYLE_FIELDS, BODY_FIELDS, blank,
} from "./lib/schema.js";
import { buildContext } from "./lib/context.js";
import { DEMO_PATIENTS, isDemoRecord, hasEnteredData } from "./lib/demoPatients.js";
import {
  toDisplay, toSI, unitLabel,
  getImplausibleLabs,
  computeCompleteness, computeDomainCoverage, confidenceLabel,
  phenoAgeEligible, missingPhenoAgeInputs, calcPhenoAge, PHENOAGE_DISCLAIMER,
  calcPREVENT, PREVENT_DISCLAIMER,
} from "./lib/algorithms/index.js";

// ─── AI call wrappers ─────────────────────────────────────────────────────────
// These functions call askAI with the correct prompt and parse the response.
// They do NOT construct the prompt text — that lives in lib/prompts/.

async function getOverview(ctx) {
  const txt = await askAI(SYS, buildOverviewPrompt(ctx));
  const parsed = parseOverview(txt);
  return {
    summary:       parsed.summary,
    longevityNote: parsed.longevityNote,
    promptVersion: PROMPT_BUNDLE_VERSION,
    parserVersion: PARSER_VERSION,
    scores: { overall:null, cardiovascular:null, metabolic:null, hormonal:null, longevity:null, physical:null },
    scoresBasis: { overall:"See domain coverage dials", cardiovascular:"See domain coverage dials", metabolic:"See domain coverage dials", hormonal:"See domain coverage dials", longevity:"See domain coverage dials", physical:"See domain coverage dials" },
  };
}

async function getFindings(ctx) {
  const txt = await askAI(SYS, buildFindingsPrompt(ctx));
  return {
    findings: parseFindings(txt),
    targets:  parseTargets(txt),
  };
}

async function getActionNutrition(ctx) {
  const txt = await askAI(SYS, buildActionPrompt(ctx));
  const truncated = lastCallTruncated;
  const actionPlan = parseActionPlan(txt);
  const nutrition  = parseNutrition(txt);
  // Action and nutrition share one response. When it is cut off, the action
  // half usually survives and the nutrition half is simply never written —
  // which is not a formatting problem and must not be described as one.
  return {
    actionPlan: { ...actionPlan, truncated },
    nutrition:  { ...nutrition,  truncated },
  };
}

async function getExerciseSupplements(ctx) {
  const txt = await askAI(SYS, buildExerciseSupplementsPrompt(ctx));
  const truncated = lastCallTruncated;
  return {
    exercise:    { ...parseExercise(txt), truncated },
    supplements: parseSupplements(txt),
    followUp:    parseFollowUp(txt),
  };
}


// ─── UI primitives ────────────────────────────────────────────────────────────
function LabField({ analyte, siValue, onChange, unitSys }) {
  const u = analyte.unit ? unitLabel(analyte.unit, unitSys) : (analyte.placeholder || "");
  const displayVal = analyte.unit && unitSys === "CONV" ? toDisplay(siValue, analyte.unit, "CONV") : (siValue || "");
  const base = { width:"100%", padding:"8px 10px", border:`1px solid ${C.border}`, borderRadius:6, fontSize:12, fontFamily:"'DM Mono',monospace", color:C.ink, background:C.surface, outline:"none", boxSizing:"border-box" };
  return (
    <div>
      <label style={{display:"block",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>{analyte.label}</label>
      <div style={{position:"relative"}}>
        <input type="number" value={displayVal}
          onChange={e => {
            const raw = e.target.value;
            const si = analyte.unit && unitSys === "CONV" ? toSI(raw, analyte.unit, "CONV") : raw;
            onChange(si);
          }}
          placeholder="—"
          style={base}
        />
        {u && <span style={{position:"absolute",right:7,top:"50%",transform:"translateY(-50%)",fontSize:9,color:C.inkLight,fontFamily:"'DM Mono',monospace",pointerEvents:"none"}}>{u}</span>}
      </div>
    </div>
  );
}

function SelectField({ label, value, options, onChange }) {
  return (
    <div>
      <label style={{display:"block",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>{label}</label>
      <div style={{position:"relative"}}>
        <select value={value} onChange={e=>onChange(e.target.value)}
          style={{width:"100%",padding:"8px 28px 8px 10px",border:`1px solid ${C.border}`,borderRadius:6,fontSize:12,fontFamily:"'DM Mono',monospace",color:C.ink,background:C.surface,outline:"none",appearance:"none",cursor:"pointer"}}>
          {options.map(o=><option key={o}>{o}</option>)}
        </select>
        <span style={{position:"absolute",right:8,top:"50%",transform:"translateY(-50%)",pointerEvents:"none",color:C.inkLight,fontSize:9}}>▾</span>
      </div>
    </div>
  );
}

function TextField({ label, value, onChange, placeholder, multiline }) {
  const base = { width:"100%", padding:"8px 10px", border:`1px solid ${C.border}`, borderRadius:6, fontSize:12, fontFamily:"'DM Mono',monospace", color:C.ink, background:C.surface, outline:"none", boxSizing:"border-box", resize:"vertical" };
  return (
    <div>
      <label style={{display:"block",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>{label}</label>
      {multiline
        ? <textarea value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder||"—"} rows={2} style={base}/>
        : <input type="text" value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder||"—"} style={base}/>}
    </div>
  );
}

function Pill({ level }) {
  const m = {Critical:{bg:"#FFF0F0",c:C.red,b:"#F5C5C5"},High:{bg:"#FFF8EC",c:C.amber,b:"#F0DDB5"},Medium:{bg:"#FFFBEC",c:C.gold,b:"#EDE0A5"},Low:{bg:"#F0FAF3",c:C.green,b:"#B5DEC5"},"No data":{bg:"#F2F1EE",c:C.inkLight,b:C.border}};
  const s=m[level]||m.Medium;
  return <span style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",padding:"2px 8px",borderRadius:20,background:s.bg,color:s.c,border:`1px solid ${s.b}`,whiteSpace:"nowrap"}}>{level}</span>;
}

function Dial({ label, scoreObj }) {
  if (!scoreObj) return (
    <div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:6}}>
      <div style={{width:76,height:76,borderRadius:"50%",border:`2px dashed ${C.border}`,display:"flex",alignItems:"center",justifyContent:"center"}}>
        <span style={{fontSize:9,fontFamily:"'DM Mono',monospace",color:C.inkLight,textAlign:"center",padding:4}}>No data</span>
      </div>
      <span style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.09em",textTransform:"uppercase",color:C.inkLight}}>{label}</span>
    </div>
  );
  const score = scoreObj.pct;
  const r=30, ci=2*Math.PI*r;
  const clr = score>=80?C.green:score>=60?C.gold:score>=40?C.amber:C.red;
  return (
    <div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:6}}>
      <svg width="76" height="76" viewBox="0 0 76 76">
        <circle cx="38" cy="38" r={r} fill="none" stroke={C.border} strokeWidth="5"/>
        <circle cx="38" cy="38" r={r} fill="none" stroke={clr} strokeWidth="5" strokeDasharray={`${(score/100)*ci} ${ci}`} strokeLinecap="round" transform="rotate(-90 38 38)" style={{transition:"stroke-dasharray 1s cubic-bezier(.4,0,.2,1)"}}/>
        <text x="38" y="35" textAnchor="middle" dominantBaseline="central" style={{fontSize:14,fontWeight:700,fill:C.ink,fontFamily:"'DM Mono',monospace"}}>{score}</text>
        <text x="38" y="50" textAnchor="middle" style={{fontSize:7,fill:C.inkLight,fontFamily:"'DM Mono',monospace"}}>data</text>
      </svg>
      <span style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.09em",textTransform:"uppercase",color:C.inkMid}}>{label}</span>
    </div>
  );
}

const TABS = ["overview","findings","targets","action","nutrition","exercise","supplements","monitoring"];

// ─── PDF Export ───────────────────────────────────────────────────────────────
function downloadReport(form, result, preventResult, completeness, unitSys, absentDomains, phenoResult) {
  const name = form.patient.name || "Patient";
  const date = new Date().toLocaleDateString("en-GB",{day:"2-digit",month:"long",year:"numeric"});
  const absentList = (absentDomains && absentDomains.length) ? absentDomains : [];
  const absentNote = absentList.length ? " \u00b7 No data: " + absentList.join(", ") : "";
  const noMeds = !form.history.medications;
  const warnBanner = noMeds ? `<div style="padding:10px 14px;background:#FFF8EC;border:1px solid #F0DDB5;border-radius:6px;margin-bottom:12px;font-size:12px;color:#8B5E14;">⚠ Medication reconciliation not completed — review supplement recommendations before use.</div>` : "";
  const phenoSection = phenoResult ? `<h2>Phenotypic Age — Levine 2018</h2>
    <div style="padding:14px;background:#F7F6F2;border:1px solid #E4E0D8;border-radius:8px;margin-bottom:16px;">
      <strong style="font-size:24px;">${phenoResult.phenoAge}</strong>
      <span style="font-size:13px;color:#5A554D;"> phenotypic vs ${phenoResult.chronoAge} chronological</span>
      <strong style="margin-left:12px;">${phenoResult.deltaLabel} &middot; ${phenoResult.category}</strong>
      <div style="margin-top:8px;font-size:13px;color:#5A554D;">${phenoResult.interpretation}</div>
      <div style="margin-top:10px;padding:9px 12px;background:#FFFDF6;border:1px solid #EDE0A5;border-radius:5px;">
        <div style="font-size:10px;font-family:monospace;letter-spacing:0.1em;text-transform:uppercase;color:#8B6914;margin-bottom:4px;">What this number is</div>
        <div style="font-size:11px;color:#5A554D;line-height:1.5;">${PHENOAGE_DISCLAIMER}</div>
      </div>
      <div style="margin-top:6px;font-size:11px;color:#9A9489;">${phenoResult.source}</div>
    </div>` : "";

  const prevSection = preventResult ? `<h2>AHA PREVENT — 10-Year CVD Risk</h2>
    <div style="padding:14px;background:#F5F8F5;border:1px solid #C5DDCF;border-radius:8px;margin-bottom:16px;">
      <strong style="font-size:24px;color:${preventColor(preventResult)};">${preventResult.risk}%</strong>
      <strong style="margin-left:12px;color:${preventColor(preventResult)};">${preventResult.category}</strong>
      <div style="margin-top:8px;font-size:13px;color:#5A554D;">${preventResult.recommendation}</div>
      <div style="margin-top:6px;font-size:12px;color:#4A7C65;"><strong>Lipid goal:</strong> ${preventResult.lipidGoal}</div>
      <div style="margin-top:10px;padding:9px 12px;background:#FFFDF6;border:1px solid #EDE0A5;border-radius:5px;">
        <div style="font-size:10px;font-family:monospace;letter-spacing:0.1em;text-transform:uppercase;color:#8B6914;margin-bottom:4px;">Calibration caveat</div>
        <div style="font-size:11px;color:#5A554D;line-height:1.5;">${PREVENT_DISCLAIMER}</div>
      </div>
      <div style="margin-top:6px;font-size:11px;color:#9A9489;">Source: ${preventResult.source} &middot; Horizon: ${preventResult.horizon}</div>
    </div>` : "";
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Sano Report — ${name}</title>
  <style>body{font-family:Georgia,serif;background:#F5F2EC;color:#1A1916;margin:0;padding:0}.page{max-width:800px;margin:0 auto;padding:40px;background:#FDFBF8}h2{font-size:13px;font-family:monospace;letter-spacing:0.12em;text-transform:uppercase;color:#4A7C65;border-bottom:1px solid #E2DDD5;padding-bottom:6px;margin:24px 0 12px}table{width:100%;border-collapse:collapse;margin-bottom:8px}tr:nth-child(even){background:#F5F2EC}td,th{padding:7px 12px;font-size:12px;text-align:left}.header{background:#1E3A2F;color:white;padding:20px 40px}.disc{margin-top:32px;padding:12px;background:#F5F2EC;border:1px solid #E2DDD5;border-radius:6px;font-size:11px;color:#9A9489;font-family:monospace}</style>
  </head><body>
  <div class="header">
    <div style="font-size:10px;font-family:monospace;letter-spacing:0.15em;text-transform:uppercase;color:rgba(255,255,255,0.5);margin-bottom:4px;">Sano · Health Optimization Report · ${date}</div>
    <h1 style="color:white;font-size:24px;margin:0 0 4px">${name}</h1>
    <div style="font-size:12px;color:rgba(255,255,255,0.6);font-family:monospace">${[form.patient.age&&`Age ${form.patient.age}`,form.patient.sex,form.patient.chiefGoal].filter(Boolean).join(" · ")}</div>
  </div>
  <div class="page">
    <div style="padding:10px 14px;background:#F0F5F2;border:1px solid #C5DDCF;border-radius:6px;margin-bottom:16px;font-size:12px;color:#2D5441;font-family:monospace;">Data completeness: ${completeness.filled}/${completeness.total} points (${completeness.pct}%) · Confidence: ${confidenceLabel(completeness.pct)} · Unit system: ${unitSys}${absentNote}</div>
    ${warnBanner}
    <h2>Clinical Summary</h2><p style="font-size:14px;line-height:1.7;color:#5A554D;">${result.summary}</p>
    <p style="font-size:13px;line-height:1.7;color:#2D5441;font-style:italic;">${result.longevityNote}</p>
    ${phenoSection}
    ${prevSection}
    <h2>Key Findings</h2>
    <table><thead><tr style="background:#1E3A2F;color:white"><th>Finding</th><th>Priority</th><th>Detail</th><th>Inputs Used</th></tr></thead><tbody>
    ${(result.findings||[]).map(f=>`<tr><td><strong>${f.title}</strong></td><td style="font-size:10px;text-transform:uppercase;font-weight:700;color:${f.priority==="Critical"?C.red:f.priority==="High"?C.amber:f.priority==="Medium"?C.gold:C.green}">${f.priority}</td><td>${f.detail}</td><td style="font-size:11px;color:#9A9489;">${f.inputsUsed||""}</td></tr>`).join("")}
    </tbody></table>
    <h2>Biomarker Targets</h2>
    <table><thead><tr style="background:#1E3A2F;color:white"><th>Biomarker</th><th>Current</th><th>Target</th><th>Type</th><th>Source</th><th>Timeline</th></tr></thead><tbody>
    ${(result.targets||[]).map(t=>`<tr><td><strong>${t.biomarker}</strong></td><td style="color:#8B5E14;">${t.current}</td><td style="color:#1A5C35;">${t.optimal}</td><td style="font-size:10px;">${t.targetType||""}</td><td style="font-size:10px;color:#9A9489;">${t.source||""}</td><td style="color:#9A9489;">${t.timeline}</td></tr>`).join("")}
    </tbody></table>
    <h2>Action Plan</h2>
    ${[["Start Immediately",result.actionPlan?.now],["3 Months",result.actionPlan?.threeMonths],["6 Months",result.actionPlan?.sixMonths]].map(([l,items])=>items?.length?`<strong style="font-size:11px;text-transform:uppercase;font-family:monospace;">${l}</strong><ul>${items.map(a=>`<li style="font-size:13px;color:#5A554D;margin-bottom:4px;">${a}</li>`).join("")}</ul>`:``).join("")}
    <h2>Supplements</h2>
    ${warnBanner}
    <table><thead><tr style="background:#1E3A2F;color:white"><th>Supplement</th><th>Timing</th><th>Rationale & Basis</th><th>Interaction</th></tr></thead><tbody>
    ${(result.supplements||[]).map(s=>`<tr><td><strong>${s.name}</strong></td><td>${s.timing}</td><td>${s.rationale}</td><td style="font-size:11px;color:${s.interaction&&s.interaction.startsWith("Flag")?"#8B2020":"#9A9489"}">${s.interaction||""}</td></tr>`).join("")}
    </tbody></table>
    <h2>Follow-Up</h2>
    ${[["2 Weeks","twoWeeks"],["1 Month","oneMonth"],["3 Months","threeMonths"],["6 Months","sixMonths"]].map(([l,k])=>result.followUp?.[k]?`<div style="display:grid;grid-template-columns:90px 1fr;gap:12px;padding:8px 0;border-bottom:1px solid #E2DDD5"><strong style="font-size:11px;font-family:monospace;color:#4A7C65;">${l}</strong><span style="font-size:13px;color:#5A554D;">${result.followUp[k]}</span></div>`:``).join("")}
    ${isDemoRecord(form) ? `<div style="padding:12px 16px;margin:18px 0 8px;background:#FFF8EC;border:2px solid #E8C96A;border-radius:8px;">
      <strong style="font-size:12px;font-family:monospace;letter-spacing:0.12em;text-transform:uppercase;color:#8B6914;">Example patient &mdash; not a real person</strong>
      <div style="margin-top:5px;font-size:12px;color:#5A554D;">This report was generated from invented data to demonstrate the tool. It does not describe a real patient and must not be filed, shared or acted on as a clinical record.</div>
    </div>` : ""}
    <div class="disc"><strong>CLINICAL DECISION SUPPORT TOOL</strong><br>Sano outputs are intended to support, not replace, clinician judgement. All recommendations must be reviewed and validated by a licensed clinician before acting. This tool does not store patient data beyond the current session. No PHI is retained.</div>
  </div></body></html>`;
  const blob = new Blob([html],{type:"text/html"});
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  // Keep the filename plain: these get emailed and dropped into folders, and
  // em-dashes, commas and accents travel badly across systems. The EXAMPLE_
  // prefix is added only when the name does not already carry it, so a
  // demonstration file is always marked but never "EXAMPLE_EXAMPLE_".
  const safeName = name
    .replace(/[^\w\s-]/g, "")      // drop punctuation, keep letters/digits/space/hyphen
    .trim().replace(/\s+/g, "_")
    .slice(0, 60) || "Patient";
  const demoPrefix = isDemoRecord(form) && !/^EXAMPLE/i.test(safeName) ? "EXAMPLE_" : "";
  a.href=url; a.download=`Sano_${demoPrefix}${safeName}_${new Date().toISOString().slice(0,10)}.html`;
  a.click(); URL.revokeObjectURL(url);
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function App() {
  const [unitSys,    setUnitSys]    = useState("SI");
  const [step,       setStep]       = useState(0);
  const [form,       setForm]       = useState(blank());
  // PH1-ALG-02: whether PREVENT is included lives in the form, not in UI state,
  // so the inputs a clinician already typed survive turning it off and back on.
  const preventOn = form.prevent.enabled === true;
  const [quarantined,  setQuarantined] = useState([]);
  const [loading,    setLoad]       = useState(false);
  const [loadMsg,    setLoadMsg]    = useState("");
  const [result,     setResult]     = useState(null);
  const [prevent,    setPrevent]    = useState(null);
  const [phenoAge,   setPhenoAge]   = useState(null);

  // Loading an example replaces whatever is on screen, so a record with real
  // measurements in it is confirmed first. blank() ships defaults for sex,
  // goal and sleep quality, which is why hasEnteredData() looks only at
  // measurements — warning on the defaults would fire every time and train
  // the user to click through it.
  const loadDemo = (demo) => {
    if (hasEnteredData(form) &&
        !window.confirm("This replaces the data currently entered.\n\nLoad the example patient anyway?")) return;
    setForm(demo.build());
    setStep(0);
    setResult(null); setPrevent(null); setPhenoAge(null); setError("");
  };
  const clearDemo = () => {
    setForm(blank()); setStep(0);
    setResult(null); setPrevent(null); setPhenoAge(null); setError("");
  };
  const onDemo = isDemoRecord(form);
  const [error,      setError]      = useState(null);
  const [tab,        setTab]        = useState("overview");

  const sex = form.patient.sex;

  function setField(section, key, val) {
    setForm(f => ({...f, [section]:{...f[section],[key]:val}}));
  }

  // The algorithms module knows nothing about the UI schema, so hand it the
  // field keys that apply to this patient (sex decides which hormone panel counts).
  const fieldKeys = useMemo(() => ({
    labs:      LAB_GROUPS.flatMap(g => g.analytes.filter(a => !a.sexFilter || a.sexFilter === sex).map(a => a.key)),
    body:      BODY_FIELDS.map(f => f.key),
    lifestyle: LIFESTYLE_FIELDS.map(f => f.key),
  }), [sex]);
  const completeness = useMemo(() => computeCompleteness(form, fieldKeys), [form, fieldKeys]);

  // PH1-AI-04: per-domain coverage drives both the dials and the AI's absent-domain rules
  const domainCoverage = useMemo(() => computeDomainCoverage(form, sex), [form, sex]);
  const absentDomains  = useMemo(
    () => Object.keys(domainCoverage)
            .filter(d => domainCoverage[d].absent)
            .map(d => domainCoverage[d].label),
    [domainCoverage]
  );

  async function generate() {
    setLoad(true); setError(null);
    // ── P0.2: Plausibility check — quarantine out-of-range values ──
    const flagged = getImplausibleLabs(form.labs);
    setQuarantined(flagged);
    // Build clean labs with flagged values removed
    const cleanLabs = {...form.labs};
    flagged.forEach(f => { delete cleanLabs[f.key]; });
    const cleanForm = {...form, labs: cleanLabs};

    const pr = calcPREVENT(form.prevent, unitSys);
    setPrevent(pr);
    // From cleanLabs, not form.labs: a value quarantined as implausible must
    // not reach the biological age either.
    const pa = calcPhenoAge(cleanLabs, form.patient.age);
    setPhenoAge(pa);
    try {
      // Coverage computed from the CLEANED form, so a quarantined value never counts as present
      const coverage = computeDomainCoverage(cleanForm, form.patient.sex);
      const ctx = buildContext(cleanForm, unitSys, completeness, pr, coverage);
      if (pa) ctx["Phenotypic age (Levine 2018)"] = pa.phenoAge + " years (" + pa.deltaLabel + " vs chronological)";
      if (flagged.length > 0) ctx["QUARANTINED_VALUES"] = flagged.map(f => f.label + " (" + f.value + " - out of plausible range)").join("; ");
      setLoadMsg("Analysing available biomarkers... (1/4)");
      let r1;
      try { r1 = await getOverview(ctx); }
      catch(e) { throw new Error("Step 1 (Overview): " + e.message); }

      setLoadMsg("Identifying clinical findings and targets... (2/4)");
      let r2;
      try { r2 = await getFindings(ctx); }
      catch(e) { throw new Error("Step 2 (Findings): " + e.message); }

      setLoadMsg("Building action plan and nutrition... (3/4)");
      let r3;
      try { r3 = await getActionNutrition(ctx); }
      catch(e) { throw new Error("Step 3 (Action): " + e.message); }

      setLoadMsg("Designing exercise and supplement protocol... (4/4)");
      let r4;
      try { r4 = await getExerciseSupplements(ctx); }
      catch(e) { throw new Error("Step 4 (Exercise/Supplements): " + e.message); }
      setResult({...r1,...r2,...r3,...r4});
      setTab("overview");
    } catch(e) {
      console.error('Generation error:', e);
      setError(e.message || "Error generating report — tap Retry.");
    }
    setLoad(false);
  }

  const css = `
    @import url('https://fonts.googleapis.com/css2?family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&family=DM+Mono:wght@300;400;500&display=swap');
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0;}
    ::-webkit-scrollbar{width:4px;height:4px;} ::-webkit-scrollbar-track{background:${C.bg};} ::-webkit-scrollbar-thumb{background:${C.borderDk};border-radius:2px;}
    .fade{animation:fadeUp .45s ease both;}
    @keyframes fadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
    .btn-p{padding:10px 24px;border-radius:6px;border:none;cursor:pointer;background:${C.accent};color:#fff;font-family:'DM Mono',monospace;font-size:11px;letter-spacing:.09em;text-transform:uppercase;transition:background .2s,transform .15s;}
    .btn-p:hover{background:${C.accentMid};transform:translateY(-1px);}
    .btn-s{padding:9px 20px;border-radius:6px;cursor:pointer;background:transparent;color:${C.inkMid};border:1px solid ${C.border};font-family:'DM Mono',monospace;font-size:11px;letter-spacing:.09em;text-transform:uppercase;transition:all .2s;}
    .btn-s:hover{border-color:${C.borderDk};color:${C.ink};}
    .btn-unit{padding:5px 12px;border-radius:4px;cursor:pointer;font-family:'DM Mono',monospace;font-size:10px;letter-spacing:.08em;text-transform:uppercase;transition:all .18s;border:1px solid ${C.border};}
    .tab{padding:7px 14px;border-radius:20px;cursor:pointer;white-space:nowrap;font-family:'DM Mono',monospace;font-size:10px;letter-spacing:.07em;text-transform:uppercase;border:1px solid transparent;color:${C.inkMid};transition:all .18s;background:none;}
    .tab:hover{color:${C.ink};border-color:${C.border};} .tab.on{background:${C.accent};color:#fff;border-color:${C.accent};}
    .card{background:${C.surface};border:1px solid ${C.border};border-radius:10px;padding:22px;}
    .sh{font-family:'DM Mono',monospace;font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:${C.accentLt};border-bottom:1px solid ${C.border};padding-bottom:8px;margin-bottom:16px;}
    .warn{background:#FFF8EC;border:1px solid #F0DDB5;border-radius:6px;padding:10px 14px;font-size:12px;color:${C.amber};font-family:'DM Mono',monospace;}
    .source{font-size:10px;font-family:'DM Mono',monospace;color:${C.inkLight};font-style:italic;margin-top:4px;}
    input::placeholder,textarea::placeholder{color:${C.inkLight};}
    @keyframes spin{to{transform:rotate(360deg)}} .spinner{width:32px;height:32px;border:3px solid ${C.border};border-top-color:${C.accentLt};border-radius:50%;animation:spin 0.8s linear infinite;margin:0 auto 18px;}
    .completeness-bar-fill{height:100%;border-radius:3px;background:${C.accentLt};transition:width .6s ease;}
  `;

  return (
    <div style={{minHeight:"100vh",background:C.bg,fontFamily:"'Libre Baskerville',Georgia,serif",color:C.ink}}>
      <style>{css}</style>

      {/* ── Header ── */}
      <header style={{background:C.accent,padding:"0 28px",display:"flex",alignItems:"center",justifyContent:"space-between",height:52}}>
        <div style={{display:"flex",alignItems:"baseline",gap:10}}>
          <span style={{color:"#fff",fontSize:15,fontWeight:700,letterSpacing:"0.04em"}}>Sano</span>
          <span style={{color:"rgba(255,255,255,0.4)",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.12em",textTransform:"uppercase"}}>Performance Medicine</span>
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center"}}>
          {/* Unit toggle — P1.2: label accurately; not all analytes switch */}
          <div style={{display:"flex",gap:0,borderRadius:5,overflow:"hidden",border:`1px solid rgba(255,255,255,0.2)`}}>
            {["SI","CONV"].map(u=>(
              <button key={u} className="btn-unit"
                style={{background:unitSys===u?"rgba(255,255,255,0.2)":"transparent",color:unitSys===u?"#fff":"rgba(255,255,255,0.5)",borderRadius:0,border:"none"}}
                onClick={()=>setUnitSys(u)}>{u==="SI"?"SI units":"Conventional"}</button>
            ))}
          </div>
          {result && <button className="btn-s" style={{color:"rgba(255,255,255,0.7)",borderColor:"rgba(255,255,255,0.2)",padding:"5px 14px",fontSize:10}} onClick={()=>{setResult(null);setStep(0);setForm(blank());}}>New Patient</button>}
          {result && <button className="btn-s" style={{color:"rgba(255,255,255,0.7)",borderColor:"rgba(255,255,255,0.25)",padding:"5px 14px",fontSize:10,background:"rgba(255,255,255,0.08)"}} onClick={()=>downloadReport(form,result,prevent,completeness,unitSys,absentDomains,phenoAge)}>Download PDF</button>}
        </div>
      </header>

      {/* ── INPUT FLOW ── */}
      {!result && !loading && (
        <div style={{maxWidth:860,margin:"0 auto",padding:"36px 24px"}}>
          {/* Example-patient banner. Stays up for as long as example data is
              loaded: this tool is used in a real clinic, and a demonstration
              record left in a half-filled form is exactly the thing that gets
              mistaken for the person in the chair. */}
          {onDemo && (
            <div style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap",padding:"10px 16px",marginBottom:16,background:"#FFF8EC",border:`1px solid #F0DDB5`,borderRadius:8}}>
              <span style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.12em",textTransform:"uppercase",color:C.gold,fontWeight:700}}>Example patient</span>
              <span style={{fontSize:12,color:C.inkMid}}>Invented data, for demonstration. Not a real person.</span>
              <button onClick={clearDemo} style={{marginLeft:"auto",padding:"5px 12px",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.06em",textTransform:"uppercase",background:"transparent",border:`1px solid ${C.gold}`,color:C.gold,borderRadius:5,cursor:"pointer"}}>Clear</button>
            </div>
          )}

          {/* Step bar */}
          <div style={{display:"flex",marginBottom:32,borderRadius:8,overflow:"hidden",border:`1px solid ${C.border}`}}>
            {STEPS.map((s,i)=>(
              <div key={s.id} onClick={()=>i<step&&setStep(i)} style={{flex:1,padding:"10px 6px",textAlign:"center",background:i===step?C.accent:i<step?"#E8F0EC":C.surface,borderRight:i<STEPS.length-1?`1px solid ${C.border}`:"none",cursor:i<step?"pointer":"default",transition:"background .2s"}}>
                <div style={{fontSize:13,marginBottom:2,color:i===step?"#fff":i<step?C.accentLt:C.borderDk}}>{s.icon}</div>
                <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:i===step?"#fff":i<step?C.accentMid:C.inkLight,lineHeight:1.2}}>{s.label}</div>
              </div>
            ))}
          </div>

          <div className="fade">
            <h2 style={{fontSize:22,fontWeight:400,marginBottom:4}}>{STEPS[step].label}</h2>
            <p style={{fontSize:12,color:C.inkMid,fontFamily:"'DM Mono',monospace",marginBottom:20}}>
              {["Patient demographics and optimisation goal.","Medical history, medications, supplements, allergies.","Enter available lab values. Leave unknown fields blank.","Sleep, exercise, diet, and lifestyle habits.","Physical measurements. Leave blank if not available."][step]}
            </p>

            <div className="card">
              {/* PATIENT */}
              {step===0 && (
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:18}}>
                  <TextField label="Full Name" value={form.patient.name} onChange={v=>setField("patient","name",v)}/>
                  <div><label style={{display:"block",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>Age</label>
                    <input type="number" value={form.patient.age} onChange={e=>setField("patient","age",e.target.value)} placeholder="e.g. 42" style={{width:"100%",padding:"8px 10px",border:`1px solid ${C.border}`,borderRadius:6,fontSize:12,fontFamily:"'DM Mono',monospace",color:C.ink,background:C.surface,outline:"none"}}/>
                  </div>
                  <SelectField label="Sex" value={form.patient.sex} options={["Male","Female"]} onChange={v=>setField("patient","sex",v)}/>
                  <SelectField label="Primary Health Goal" value={form.patient.chiefGoal} options={["Longevity & Prevention","Energy & Performance","Cardiovascular Health","Metabolic Optimisation","Hormonal Balance","Weight & Body Composition","Cognitive Performance"]} onChange={v=>setField("patient","chiefGoal",v)}/>
                  <div style={{gridColumn:"1/-1"}}>
                    <SelectField label="Target Philosophy (applies to all biomarker targets)" value={form.patient.targetPhilosophy} options={["Guideline-based (ACC/AHA)","Guideline-based (ESC)","Aggressive prevention (longevity-optimised)"]} onChange={v=>setField("patient","targetPhilosophy",v)}/>
                    <p style={{fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace",marginTop:6}}>Guideline-based targets follow published ACC/AHA or ESC thresholds by risk tier. Aggressive prevention targets run ahead of current guideline consensus and will be labelled as such in the report.</p>
                  </div>

                  {/* Load a worked example. Sano asks for about fifty fields,
                      which is right for a consultation and impossible in a
                      demonstration. Offered only on the first step and only
                      when no example is already loaded. */}
                  {!onDemo && (
                    <div style={{gridColumn:"1/-1",marginTop:4,paddingTop:16,borderTop:`1px solid ${C.border}`}}>
                      <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:8}}>
                        Or load a worked example
                      </div>
                      <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
                        {DEMO_PATIENTS.map(d => (
                          <button key={d.id} onClick={()=>loadDemo(d)} title={d.summary}
                            style={{flex:"1 1 240px",textAlign:"left",padding:"10px 14px",background:C.surface,border:`1px solid ${C.border}`,borderRadius:7,cursor:"pointer",transition:"border-color .15s"}}
                            onMouseEnter={e=>e.currentTarget.style.borderColor=C.accentLt}
                            onMouseLeave={e=>e.currentTarget.style.borderColor=C.border}>
                            <div style={{fontSize:12,fontWeight:700,color:C.ink,marginBottom:3}}>{d.label}</div>
                            <div style={{fontSize:11,color:C.inkMid,lineHeight:1.45}}>{d.summary}</div>
                          </button>
                        ))}
                      </div>
                      <p style={{fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace",marginTop:8}}>
                        Invented patients, for demonstration. Clearly marked while loaded.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* HISTORY & MEDICATIONS */}
              {step===1 && (
                <div style={{display:"flex",flexDirection:"column",gap:16}}>
                  <div className="warn">⚕ Medication reconciliation is required before supplement recommendations can be generated. If left blank, a safety warning will appear on the report.</div>
                  <TextField label="Current medications (list with doses)" value={form.history.medications} onChange={v=>setField("history","medications",v)} placeholder="e.g. Rosuvastatin 10mg OD, Metformin 500mg BD..." multiline/>
                  <TextField label="Current supplements" value={form.history.supplements} onChange={v=>setField("history","supplements",v)} placeholder="e.g. Vitamin D 2000 IU, Omega-3 2g..." multiline/>
                  <TextField label="Allergies / intolerances" value={form.history.allergies} onChange={v=>setField("history","allergies",v)} placeholder="e.g. Penicillin, shellfish..."/>
                  <TextField label="Active medical conditions" value={form.history.conditions} onChange={v=>setField("history","conditions",v)} placeholder="e.g. T2DM, hypertension, hypothyroidism..." multiline/>
                  <TextField label="Family history (premature CVD, cancer, dementia, diabetes)" value={form.history.familyHx} onChange={v=>setField("history","familyHx",v)} placeholder="e.g. Father: MI age 52, Mother: T2DM" multiline/>
                  {sex === "Female" && (
                    <TextField label="Reproductive / menopausal status" value={form.history.femaleRepro} onChange={v=>setField("history","femaleRepro",v)} placeholder="e.g. Perimenopausal, LMP 3 months ago, OCP use..." multiline/>
                  )}
                  <SelectField label="Sleep apnoea screen — Do you snore loudly, feel unrefreshed, or have witnessed apnoeas?" value={form.history.sleepApneaScreen} options={["No","Yes — screen for OSA"]} onChange={v=>setField("history","sleepApneaScreen",v)}/>
                </div>
              )}

              {/* LABS */}
              {step===2 && (
                <div>
                  {LAB_GROUPS.map(g => {
                    const analytes = g.analytes.filter(a => !a.sexFilter || a.sexFilter === sex);
                    if (analytes.length === 0) return null;
                    return (
                      <div key={g.group} style={{marginBottom:24}}>
                        <div className="sh">{g.group}</div>
                        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:14}}>
                          {analytes.map(a=>(
                            <LabField key={a.key} analyte={a} siValue={form.labs[a.key]||""} onChange={v=>setField("labs",a.key,v)} unitSys={unitSys}/>
                          ))}
                        </div>
                      </div>
                    );
                  })}

                  {/* PREVENT toggle */}
                  <div style={{borderTop:`1px solid ${C.border}`,paddingTop:18,marginTop:4}}>
                    <div onClick={()=>setField("prevent","enabled",!preventOn)} style={{display:"flex",alignItems:"center",gap:12,cursor:"pointer",userSelect:"none"}}>
                      <div style={{width:20,height:20,borderRadius:"50%",border:`2px solid ${preventOn?C.accentLt:C.borderDk}`,background:preventOn?C.accentLt:"transparent",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,transition:"all .2s"}}>
                        {preventOn && <div style={{width:7,height:7,borderRadius:"50%",background:"#fff"}}/>}
                      </div>
                      <div>
                        <span style={{fontSize:13,fontWeight:700,color:preventOn?C.accentMid:C.ink}}>Include AHA PREVENT 10-year CVD risk</span>
                        <span style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:C.inkLight,marginLeft:10}}>Optional · Khan et al., Circulation 2023</span>
                        {!preventOn && (
                          <div style={{fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace",marginTop:3}}>
                            Off by default. No cardiovascular risk score appears in the report unless you turn this on.
                          </div>
                        )}
                      </div>
                      <div style={{marginLeft:"auto",fontSize:10,color:preventOn?C.accentMid:C.inkLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>{preventOn?"● included":"○ off"}</div>
                    </div>

                    {preventOn && (
                      <div style={{marginTop:16,padding:18,background:"#F0F5F2",borderRadius:8,border:`1px solid #C5DDCF`}}>
                        {/* Calibration caveat — shown before any score is produced */}
                        <div style={{padding:"9px 12px",background:"#FFFDF6",border:`1px solid #EDE0A5`,borderRadius:6,marginBottom:16}}>
                          <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.gold,marginBottom:4}}>Calibration caveat</div>
                          <span style={{fontSize:11,color:C.inkMid,lineHeight:1.55}}>{PREVENT_DISCLAIMER}</span>
                        </div>
                        {/* Base model */}
                        <div className="sh" style={{color:C.accentMid,borderColor:"#C5DDCF"}}>Base model inputs (required for calculation)</div>
                        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:14,marginBottom:20}}>
                          {PREVENT_BASE.map(f => {
                            if (f.type === "select") return (
                              <SelectField key={f.key} label={f.label} value={form.prevent[f.key]||f.options[0]} options={f.options} onChange={v=>setField("prevent",f.key,v)}/>
                            );
                            const u = f.unit ? unitLabel(f.unit, unitSys) : (f.placeholder||"");
                            return (
                              <div key={f.key}>
                                <label style={{display:"block",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>{f.label}</label>
                                <div style={{position:"relative"}}>
                                  <input type="number" value={form.prevent[f.key]||""} onChange={e=>setField("prevent",f.key,e.target.value)} placeholder="—" style={{width:"100%",padding:"8px 10px",border:`1px solid #C5DDCF`,borderRadius:6,fontSize:12,fontFamily:"'DM Mono',monospace",color:C.ink,background:"#FDFBF8",outline:"none"}}/>
                                  {u && <span style={{position:"absolute",right:7,top:"50%",transform:"translateY(-50%)",fontSize:9,color:C.inkLight,fontFamily:"'DM Mono',monospace",pointerEvents:"none"}}>{u}</span>}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {/* Risk enhancers — clearly separated */}
                        <div className="sh" style={{color:C.amber,borderColor:"#F0DDB5"}}>Risk enhancers — reclassification only (NOT part of PREVENT calculation)</div>
                        <p style={{fontSize:10,color:C.inkMid,fontFamily:"'DM Mono',monospace",marginBottom:12}}>These variables are used by ACC/AHA to reclassify borderline/intermediate risk. They do not enter the PREVENT equations.</p>
                        <div style={{display:"flex",flexDirection:"column",gap:8}}>
                          {RISK_ENHANCERS.map(re=>(
                            <div key={re.key} style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
                              <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",flex:1}}>
                                <input type="checkbox" checked={!!form.enhancers[re.key]} onChange={e=>setField("enhancers",re.key,e.target.checked)}
                                  style={{accentColor:C.accent,width:14,height:14}}/>
                                <span style={{fontSize:12,color:C.inkMid}}>{re.label}</span>
                              </label>
                              {re.hasInput && form.enhancers[re.key] && (
                                <input type="number" value={form.enhancers[re.inputKey]||""} onChange={e=>setField("enhancers",re.inputKey,e.target.value)}
                                  placeholder={re.inputLabel} style={{width:140,padding:"6px 10px",border:`1px solid ${C.border}`,borderRadius:6,fontSize:12,fontFamily:"'DM Mono',monospace",color:C.ink,background:C.surface,outline:"none"}}/>
                              )}
                            </div>
                          ))}
                        </div>
                        <p style={{fontSize:10,color:C.accentMid,fontFamily:"'DM Mono',monospace",marginTop:12}}>Score calculated on report generation using AHA PREVENT equations (Khan et al., Circulation 2023).</p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* LIFESTYLE */}
              {step===3 && (
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:16}}>
                  {LIFESTYLE_FIELDS.map(f=>{
                    if (f.type==="select") return <SelectField key={f.key} label={f.label} value={form.lifestyle[f.key]||f.options[0]} options={f.options} onChange={v=>setField("lifestyle",f.key,v)}/>;
                    if (f.type==="text") return <TextField key={f.key} label={f.label} value={form.lifestyle[f.key]||""} onChange={v=>setField("lifestyle",f.key,v)} placeholder={f.placeholder||"—"}/>;
                    return (
                      <div key={f.key}>
                        <label style={{display:"block",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>{f.label}</label>
                        <div style={{position:"relative"}}>
                          <input type="number" value={form.lifestyle[f.key]||""} onChange={e=>setField("lifestyle",f.key,e.target.value)} placeholder={f.unit||"—"} style={{width:"100%",padding:"8px 10px",border:`1px solid ${C.border}`,borderRadius:6,fontSize:12,fontFamily:"'DM Mono',monospace",color:C.ink,background:C.surface,outline:"none"}}/>
                          {f.unit && <span style={{position:"absolute",right:7,top:"50%",transform:"translateY(-50%)",fontSize:9,color:C.inkLight,fontFamily:"'DM Mono',monospace",pointerEvents:"none"}}>{f.unit}</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* BODY */}
              {step===4 && (
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:16}}>
                  {BODY_FIELDS.map(f=>{
                    const u = f.unit ? unitLabel(f.unit, unitSys) : (f.placeholder||"");
                    return (
                      <div key={f.key}>
                        <label style={{display:"block",fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.08em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>{f.label}</label>
                        <div style={{position:"relative"}}>
                          <input type="number" value={form.body[f.key]||""} onChange={e=>setField("body",f.key,e.target.value)} placeholder="—" style={{width:"100%",padding:"8px 10px",border:`1px solid ${C.border}`,borderRadius:6,fontSize:12,fontFamily:"'DM Mono',monospace",color:C.ink,background:C.surface,outline:"none"}}/>
                          {u && <span style={{position:"absolute",right:7,top:"50%",transform:"translateY(-50%)",fontSize:9,color:C.inkLight,fontFamily:"'DM Mono',monospace",pointerEvents:"none"}}>{u}</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:18}}>
              {step>0?<button className="btn-s" onClick={()=>setStep(s=>s-1)}>← Back</button>:<span/>}
              <span style={{fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace"}}>Blank fields are skipped — report notes missing data</span>
              {step<STEPS.length-1
                ?<button className="btn-p" onClick={()=>setStep(s=>s+1)}>Continue →</button>
                :<button className="btn-p" onClick={generate}>Generate Report ✦</button>}
            </div>
          </div>
        </div>
      )}

      {/* ── LOADING ── */}
      {loading && (
        <div style={{maxWidth:500,margin:"0 auto",padding:"100px 24px",textAlign:"center"}}>
          <div className="spinner"/>
          <h2 style={{fontSize:20,fontWeight:400,marginBottom:10}}>Analysing patient data</h2>
          <p style={{fontSize:12,color:C.accentLt,fontFamily:"'DM Mono',monospace",marginBottom:24}}>{loadMsg}</p>
          <div style={{background:C.surface,border:`1px solid ${C.border}`,borderRadius:8,padding:"14px 18px",textAlign:"left"}}>
            {["Biomarkers & Scores","Findings & Targets","Action Plan & Nutrition","Exercise & Supplements"].map((s,i)=>{
              const words=["Analysing","Identifying","Building","Designing"];
              const done=words.slice(i+1).some(w=>loadMsg.includes(w));
              const active=loadMsg.includes(words[i]);
              return <div key={s} style={{display:"flex",alignItems:"center",gap:10,padding:"7px 0",borderBottom:i<3?`1px solid ${C.border}`:"none"}}>
                <div style={{width:16,height:16,borderRadius:"50%",background:done?C.green:active?C.accentLt:C.border,display:"flex",alignItems:"center",justifyContent:"center",fontSize:9,color:"#fff",fontWeight:700,flexShrink:0}}>{done?"✓":active?"~":i+1}</div>
                <span style={{fontSize:12,color:done?C.green:active?C.ink:C.inkLight,fontFamily:"'DM Mono',monospace"}}>{s}</span>
              </div>;
            })}
          </div>
        </div>
      )}

      {/* ── ERROR ── */}
      {error && !loading && (
        <div style={{maxWidth:500,margin:"0 auto",padding:"60px 24px",textAlign:"center"}}>
          <p style={{color:C.red,marginBottom:8,fontFamily:"'DM Mono',monospace",fontSize:12}}>{error}</p>
          <p style={{color:C.inkMid,marginBottom:24,fontSize:13}}>Tap Retry — it usually resolves on the second attempt.</p>
          <div style={{display:"flex",gap:10,justifyContent:"center"}}>
            <button className="btn-p" onClick={generate}>Retry</button>
            <button className="btn-s" onClick={()=>{setError(null);setStep(4);}}>Edit Data</button>
          </div>
        </div>
      )}

      {/* ── RESULTS ── */}
      {result && !loading && (
        <div style={{maxWidth:980,margin:"0 auto",padding:"32px 24px 80px"}}>

          {/* Patient header */}
          <div className="fade" style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:20,flexWrap:"wrap",gap:16}}>
            <div>
              <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.12em",textTransform:"uppercase",color:C.inkLight,marginBottom:5}}>Health Optimisation Report</div>
              <h1 style={{fontSize:28,fontWeight:700}}>{form.patient.name||"Patient"}</h1>
              <p style={{fontSize:12,color:C.inkMid,fontFamily:"'DM Mono',monospace",marginTop:4}}>
                {[form.patient.age&&`Age ${form.patient.age}`,form.patient.sex].filter(Boolean).join(" · ")}
              </p>
              <p style={{fontSize:11,color:C.accentLt,fontFamily:"'DM Mono',monospace",marginTop:3}}>Goal: {form.patient.chiefGoal} · Targets: {form.patient.targetPhilosophy}</p>
            </div>
            {/* Completeness indicator */}
            <div className="card" style={{minWidth:200,padding:"14px 18px"}}>
              <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.inkLight,marginBottom:8}}>Data Completeness</div>
              <div style={{fontSize:22,fontWeight:700,color:completeness.pct>=70?C.green:completeness.pct>=40?C.amber:C.red,marginBottom:6}}>{completeness.pct}%</div>
              <div style={{height:6,background:C.border,borderRadius:3,overflow:"hidden",marginBottom:6}}>
                <div className="completeness-bar-fill" style={{width:`${completeness.pct}%`}}/>
              </div>
              <div style={{fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace"}}>{completeness.filled} of {completeness.total} data points</div>
              <div style={{fontSize:10,color:completeness.pct<40?C.amber:C.inkLight,fontFamily:"'DM Mono',monospace",marginTop:3}}>
                Confidence: {confidenceLabel(completeness.pct)}
              </div>
              {absentDomains.length > 0 && (
                <div style={{marginTop:8,paddingTop:8,borderTop:`1px solid ${C.border}`}}>
                  <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.inkLight,marginBottom:5}}>No data in</div>
                  <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                    {absentDomains.map(d=>(
                      <span key={d} style={{fontSize:9,fontFamily:"'DM Mono',monospace",padding:"2px 7px",borderRadius:4,background:"#F2F1EE",color:C.inkMid,border:`1px solid ${C.border}`}}>{d}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* No-meds warning */}
          {!form.history.medications && (
            <div className="warn fade" style={{marginBottom:14}}>
              ⚠ Medication reconciliation not completed — supplement recommendations require clinician review before use.
            </div>
          )}

          {/* P0.2: Quarantined values banner */}
          {quarantined.length > 0 && (
            <div style={{padding:"10px 16px",background:"#FFF0F0",border:`1px solid #F5C5C5`,borderRadius:8,marginBottom:12,fontSize:12,fontFamily:"'DM Mono',monospace",color:C.red}} className="fade">
              <strong>Values excluded from analysis — implausible entries detected:</strong>
              <div style={{marginTop:6,display:"flex",flexDirection:"column",gap:4}}>
                {quarantined.map((f,i)=>(
                  <div key={i}>⊘ {f.label}: entered {f.value} — plausible range {f.min}–{f.max}. Return to Labs to correct.</div>
                ))}
              </div>
            </div>
          )}

          {/* Example-patient banner, repeated on the report.
              The report is the part that gets screenshotted, printed and
              downloaded as a PDF, so it has to carry the marking itself.
              Relying on the "EXAMPLE —" name prefix alone would let a
              demonstration report travel without one. */}
          {onDemo && (
            <div style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap",padding:"10px 16px",marginBottom:12,background:"#FFF8EC",border:`1px solid #F0DDB5`,borderRadius:8}} className="fade">
              <span style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.12em",textTransform:"uppercase",color:C.gold,fontWeight:700}}>Example patient</span>
              <span style={{fontSize:12,color:C.inkMid}}>This report was generated from invented data for demonstration. It does not describe a real person.</span>
            </div>
          )}

          {/* Disclaimer */}
          <div style={{padding:"8px 14px",background:"#F0F5F2",border:`1px solid #C5DDCF`,borderRadius:6,marginBottom:14,fontSize:10,color:C.accentMid,fontFamily:"'DM Mono',monospace"}} className="fade">
            CLINICAL DECISION SUPPORT TOOL · Outputs support, not replace, clinician judgement · No patient data is stored beyond this session
          </div>

          {/* Domain score dials — data-gated */}
          <div className="card fade" style={{marginBottom:14}}>
            <div className="sh">Domain Data Coverage <span style={{fontWeight:300,textTransform:"none",letterSpacing:0}}>(dial shows % of domain inputs available — not a health score)</span></div>
            <div style={{display:"flex",justifyContent:"space-around",flexWrap:"wrap",gap:14}}>
              {Object.entries(domainCoverage).map(([k,v])=><Dial key={k} label={k} scoreObj={v.absent?null:v}/>)}
            </div>
            <p style={{fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace",textAlign:"center",marginTop:12}}>
              Scores show data coverage, not health quality. Scores and findings are generated only from available inputs — no values are inferred.
            </p>
          </div>

          {/* Phenotypic age — a figure when all nine inputs are present,
              otherwise a precise statement of what is still needed. */}
          {phenoAge ? (
            <div style={{background:"#F7F6F2",border:`1px solid ${C.border}`,borderRadius:10,padding:"16px 22px",marginBottom:14}} className="fade">
              <div style={{display:"flex",alignItems:"center",gap:22,flexWrap:"wrap",marginBottom:10}}>
                <div style={{textAlign:"center"}}>
                  <div style={{fontSize:30,fontWeight:700,color:phenoColor(phenoAge)}}>{phenoAge.phenoAge}</div>
                  <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",color:C.inkLight,letterSpacing:"0.08em",textTransform:"uppercase"}}>phenotypic</div>
                </div>
                <div style={{textAlign:"center"}}>
                  <div style={{fontSize:30,fontWeight:700,color:C.inkLight}}>{phenoAge.chronoAge}</div>
                  <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",color:C.inkLight,letterSpacing:"0.08em",textTransform:"uppercase"}}>chronological</div>
                </div>
                <div style={{flex:1,minWidth:220}}>
                  <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.12em",textTransform:"uppercase",color:C.inkMid,marginBottom:4}}>Phenotypic Age — Levine 2018</div>
                  <div style={{fontSize:15,fontWeight:700,color:phenoColor(phenoAge),marginBottom:3}}>{phenoAge.deltaLabel} · {phenoAge.category}</div>
                  <p style={{fontSize:13,color:C.inkMid,lineHeight:1.5}}>{phenoAge.interpretation}</p>
                </div>
              </div>
              <div style={{marginTop:10,padding:"8px 12px",background:"#FFFDF6",border:`1px solid #EDE0A5`,borderRadius:5}}>
                <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.gold,marginBottom:4}}>What this number is</div>
                <span style={{fontSize:11,color:C.inkMid,lineHeight:1.5}}>{PHENOAGE_DISCLAIMER}</span>
              </div>
              <div className="source" style={{marginTop:8}}>{phenoAge.source} · {phenoAge.horizon}</div>
            </div>
          ) : (
            <div style={{padding:"8px 14px",background:"#FFF8EC",border:`1px solid #F0DDB5`,borderRadius:6,marginBottom:14,fontSize:11,color:C.amber,fontFamily:"'DM Mono',monospace"}} className="fade">
              <strong>Phenotypic Age (Levine 2018):</strong>{" "}
              {!form.patient.age
                ? "Not calculated — the patient's age is needed."
                : missingPhenoAgeInputs(form.labs).length
                  ? `Not calculated. Still needed: ${missingPhenoAgeInputs(form.labs).join(", ")}.`
                  : "Not calculated — outside the age range this model was developed on (20–100)."}
            </div>
          )}

          {/* Summary */}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:14}}>
            <div className="card fade">
              <div className="sh">Clinical Summary</div>
              <p style={{fontSize:14,lineHeight:1.75,color:C.inkMid}}>{result.summary}</p>
            </div>
            <div style={{background:"#F0F5F2",border:`1px solid #C5DDCF`,borderRadius:10,padding:22}} className="fade">
              <div className="sh" style={{color:C.accentMid,borderColor:"#C5DDCF"}}>Longevity Insight</div>
              <p style={{fontSize:14,lineHeight:1.75,color:C.accentMid,fontStyle:"italic"}}>{result.longevityNote}</p>
            </div>
          </div>

          {/* PREVENT card */}
          {prevent && (
            <div style={{background:"#F5F8F5",border:`1px solid #C5DDCF`,borderRadius:10,padding:"16px 22px",marginBottom:14}} className="fade">
              <div style={{display:"flex",alignItems:"center",gap:20,flexWrap:"wrap",marginBottom:10}}>
                <div style={{textAlign:"center"}}>
                  <div style={{fontSize:30,fontWeight:700,color:preventColor(prevent)}}>{prevent.risk}%</div>
                  <div style={{fontSize:11,fontWeight:700,color:preventColor(prevent),fontFamily:"'DM Mono',monospace"}}>{prevent.category}</div>
                </div>
                <div style={{flex:1}}>
                  <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.12em",textTransform:"uppercase",color:C.accentMid,marginBottom:4}}>AHA PREVENT — 10-Year CVD Risk</div>
                  <p style={{fontSize:13,color:C.accentMid,lineHeight:1.5}}>{prevent.recommendation}</p>
                </div>
              </div>
              <div style={{padding:"7px 12px",background:"#EEF5F1",borderRadius:5,border:`1px solid #C5DDCF`,marginBottom:8}}>
                <span style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:C.accentMid}}><strong>Lipid goal:</strong> {prevent.lipidGoal}</span>
              </div>
              {/* Risk enhancers present */}
              {RISK_ENHANCERS.filter(r=>form.enhancers[r.key]).length > 0 && (
                <div>
                  <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.amber,marginBottom:6}}>Risk Enhancers Present — ACC/AHA reclassification</div>
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {RISK_ENHANCERS.filter(r=>form.enhancers[r.key]).map(r=>(
                      <span key={r.key} style={{fontSize:10,fontFamily:"'DM Mono',monospace",padding:"2px 8px",borderRadius:4,background:"#FFF8EC",color:C.amber,border:`1px solid #F0DDB5`}}>{r.label.split("—")[0].trim()}</span>
                    ))}
                  </div>
                </div>
              )}
              {prevent.implausible && (
                <div style={{marginTop:8,padding:"8px 12px",background:"#FFF0F0",border:`1px solid #F5C5C5`,borderRadius:5,fontSize:11,color:C.red,fontFamily:"'DM Mono',monospace"}}>
                  ⚠ {prevent.implausibleNote}
                </div>
              )}
              <div style={{marginTop:10,padding:"8px 12px",background:"#FFFDF6",border:`1px solid #EDE0A5`,borderRadius:5}}>
                <div style={{fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.gold,marginBottom:4}}>Calibration caveat</div>
                <span style={{fontSize:11,color:C.inkMid,lineHeight:1.5}}>{PREVENT_DISCLAIMER}</span>
              </div>
              <div className="source" style={{marginTop:8}}>{prevent.source} · Horizon: {prevent.horizon}</div>
            </div>
          )}

          {/* Tabs */}
          <div style={{display:"flex",gap:5,overflowX:"auto",paddingBottom:4,marginBottom:18}}>
            {TABS.map(t=><button key={t} className={`tab ${tab===t?"on":""}`} onClick={()=>setTab(t)}>{t}</button>)}
          </div>

          {/* OVERVIEW */}
          {tab==="overview" && (
            <div className="fade" style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
              <div className="card" style={{gridColumn:"1/-1"}}>
                <div className="sh">Top Findings</div>
                {(result.findings||[]).slice(0,4).map((f,i)=>(
                  <div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",padding:"9px 0",borderBottom:i<3?`1px solid ${C.border}`:"none",gap:10}}>
                    <span style={{fontSize:13,fontWeight:600}}>{f.title}</span>
                    <div style={{display:"flex",gap:8,alignItems:"center",flexShrink:0}}>
                      {f.inputsUsed && <span style={{fontSize:9,color:C.inkLight,fontFamily:"'DM Mono',monospace"}}>{f.inputsUsed}</span>}
                      <Pill level={f.priority}/>
                    </div>
                  </div>
                ))}
                <button className="btn-s" style={{marginTop:12,fontSize:10,padding:"7px 14px"}} onClick={()=>setTab("findings")}>View all findings</button>
              </div>
              <div className="card">
                <div className="sh" style={{color:C.red,borderColor:"#F5C5C5"}}>Start Immediately</div>
                {(result.actionPlan?.now||[]).slice(0,3).map((a,i)=>(
                  <div key={i} style={{display:"flex",gap:8,marginBottom:9}}>
                    <span style={{color:C.red,flexShrink:0,fontSize:12}}>→</span>
                    <span style={{fontSize:12,color:C.inkMid,lineHeight:1.5}}>{a}</span>
                  </div>
                ))}
                <button className="btn-s" style={{marginTop:8,fontSize:10,padding:"7px 14px"}} onClick={()=>setTab("action")}>Full plan</button>
              </div>
              <div className="card">
                <div className="sh" style={{color:C.gold,borderColor:"#EDE0A5"}}>Supplement Protocol</div>
                {!form.history.medications && <div style={{fontSize:10,color:C.amber,fontFamily:"'DM Mono',monospace",marginBottom:8}}>⚠ Meds not reconciled</div>}
                {(result.supplements||[]).slice(0,3).map((s,i)=>(
                  <div key={i} style={{padding:"7px 0",borderBottom:i<2?`1px solid ${C.border}`:"none",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <span style={{fontSize:12,fontWeight:600}}>{s.name}</span>
                    {s.interaction?.startsWith("Flag") && <span style={{fontSize:9,color:C.red,fontFamily:"'DM Mono',monospace"}}>⚠ Interaction</span>}
                  </div>
                ))}
                <button className="btn-s" style={{marginTop:10,fontSize:10,padding:"7px 14px"}} onClick={()=>setTab("supplements")}>Full protocol</button>
              </div>
              <div className="card" style={{gridColumn:"1/-1",background:"#F5F8F5",border:`1px solid #C9DDD0`}}>
                <div className="sh" style={{color:C.accentMid,borderColor:"#C9DDD0"}}>Next Follow-Up — 2 Weeks</div>
                <p style={{fontSize:13,lineHeight:1.7,color:C.accentMid}}>{result.followUp?.twoWeeks}</p>
                <button className="btn-s" style={{marginTop:12,fontSize:10,padding:"7px 14px"}} onClick={()=>setTab("monitoring")}>Full monitoring plan</button>
              </div>
            </div>
          )}

          {/* FINDINGS */}
          {tab==="findings" && (
            <div className="fade" style={{display:"flex",flexDirection:"column",gap:11}}>
              {(result.findings||[]).map((f,i)=>(
                <div key={i} className="card" style={{display:"flex",gap:16,alignItems:"flex-start",background:f.isAbsent?"#F7F6F3":C.surface,borderStyle:f.isAbsent?"dashed":"solid"}}>
                  <div style={{fontSize:16,fontWeight:700,color:C.border,fontFamily:"'DM Mono',monospace",minWidth:28}}>{f.isAbsent?"--":String(i+1).padStart(2,"0")}</div>
                  <div style={{flex:1}}>
                    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:6,flexWrap:"wrap"}}>
                      <span style={{fontSize:15,fontWeight:700}}>{f.title}</span><Pill level={f.priority}/>
                    </div>
                    <p style={{fontSize:13,color:C.inkMid,lineHeight:1.6,fontFamily:"'DM Mono',monospace",fontWeight:300}}>{f.detail}</p>
                    {f.inputsUsed && <p style={{fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace",marginTop:5}}>Based on: {f.inputsUsed}</p>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* TARGETS */}
          {tab==="targets" && (
            <div className="fade card" style={{overflowX:"auto"}}>
              <table style={{width:"100%",borderCollapse:"collapse"}}>
                <thead>
                  <tr style={{borderBottom:`2px solid ${C.border}`}}>
                    {["Biomarker","Current","Optimal Target","Type","Source","Timeline"].map(h=>(
                      <th key={h} style={{padding:"9px 12px",textAlign:"left",fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:C.inkLight,fontWeight:400}}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(result.targets||[]).map((t,i)=>(
                    <tr key={i} style={{borderBottom:`1px solid ${C.border}`}}>
                      <td style={{padding:"11px 12px",fontSize:13,fontWeight:700}}>{t.biomarker}</td>
                      <td style={{padding:"11px 12px",fontSize:12,fontFamily:"'DM Mono',monospace",color:C.amber}}>{t.current}</td>
                      <td style={{padding:"11px 12px",fontSize:12,fontFamily:"'DM Mono',monospace",color:C.green}}>{t.optimal}</td>
                      <td style={{padding:"11px 12px",fontSize:10,fontFamily:"'DM Mono',monospace",color:t.targetType?.includes("Aggressive")?C.amber:C.accentLt}}>{t.targetType}</td>
                      <td style={{padding:"11px 12px",fontSize:10,color:C.inkLight,fontFamily:"'DM Mono',monospace"}}>{t.source}</td>
                      <td style={{padding:"11px 12px",fontSize:11,color:C.inkLight}}>{t.timeline}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* ACTION */}
          {tab==="action" && (
            <div className="fade" style={{display:"flex",flexDirection:"column",gap:12}}>
              <UnreadableSection text={result.actionPlan?.unparsed} what="Action plan" truncated={result.actionPlan?.truncated}/>
              {!result.actionPlan?.unparsed &&
               [{key:"now",label:"Start Immediately",dot:C.red},{key:"threeMonths",label:"3-Month Milestones",dot:C.amber},{key:"sixMonths",label:"6-Month Goals",dot:C.green}].map(({key,label,dot})=>(
                <div key={key} className="card">
                  <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",letterSpacing:"0.1em",textTransform:"uppercase",color:dot,marginBottom:12,display:"flex",alignItems:"center",gap:7}}>
                    <div style={{width:6,height:6,borderRadius:"50%",background:dot}}/>{label}
                  </div>
                  {(result.actionPlan?.[key]||[]).map((a,i)=>(
                    <div key={i} style={{display:"flex",gap:10,alignItems:"flex-start",marginBottom:9}}>
                      <span style={{color:dot,flexShrink:0,fontSize:12}}>→</span>
                      <span style={{fontSize:13,lineHeight:1.6,color:C.inkMid}}>{a}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {/* NUTRITION */}
          {tab==="nutrition" && result.nutrition?.unparsed && (
            <div className="fade"><UnreadableSection text={result.nutrition.unparsed} what="Nutrition plan" truncated={result.nutrition.truncated}/></div>
          )}
          {tab==="nutrition" && !result.nutrition?.unparsed && (
            <div className="fade" style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
              <div className="card" style={{gridColumn:"1/-1",background:"#F5F8F5",border:`1px solid #C9DDD0`}}>
                <div className="sh" style={{color:C.accentMid,borderColor:"#C9DDD0"}}>Nutritional Strategy</div>
                <p style={{fontSize:15,color:C.accentMid}}>{result.nutrition?.approach}</p>
                {result.nutrition?.source && <p className="source">{result.nutrition.source}</p>}
              </div>
              <div className="card">
                <div className="sh">Core Principles</div>
                {(result.nutrition?.principles||[]).map((p,i)=>(
                  <div key={i} style={{display:"flex",gap:9,marginBottom:9}}>
                    <span style={{color:C.goldLt,flexShrink:0}}>◆</span>
                    <span style={{fontSize:13,lineHeight:1.6,color:C.inkMid}}>{p}</span>
                  </div>
                ))}
              </div>
              <div className="card">
                <div className="sh" style={{color:C.green,borderColor:"#B5DEC5"}}>Prioritise</div>
                {(result.nutrition?.prioritize||[]).map((f,i)=>(
                  <div key={i} style={{padding:"6px 0",borderBottom:`1px solid ${C.border}`,fontSize:13,color:C.inkMid,display:"flex",gap:7}}><span style={{color:C.green}}>+</span>{f}</div>
                ))}
                <div style={{marginTop:18,fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:".12em",textTransform:"uppercase",color:C.red,borderBottom:`1px solid #F5C5C5`,paddingBottom:8,marginBottom:14}}>Minimise</div>
                {(result.nutrition?.minimize||[]).map((f,i)=>(
                  <div key={i} style={{padding:"6px 0",borderBottom:`1px solid ${C.border}`,fontSize:13,color:C.inkMid,display:"flex",gap:7}}><span style={{color:C.red}}>−</span>{f}</div>
                ))}
              </div>
            </div>
          )}

          {/* EXERCISE */}
          {tab==="exercise" && result.exercise?.unparsed && (
            <div className="fade"><UnreadableSection text={result.exercise.unparsed} what="Exercise plan" truncated={result.exercise.truncated}/></div>
          )}
          {tab==="exercise" && !result.exercise?.unparsed && (
            <div className="fade" style={{display:"flex",flexDirection:"column",gap:12}}>
              <div className="card" style={{background:"#F0F5F2",border:`1px solid #C5DDCF`}}>
                <div className="sh" style={{color:C.accentMid,borderColor:"#C5DDCF"}}>Weekly Blueprint</div>
                <p style={{fontSize:14,color:C.accentMid}}>{result.exercise?.weeklyBlueprint}</p>
              </div>
              {(result.exercise?.zones||[]).map((z,i)=>(
                <div key={i} className="card" style={{display:"grid",gridTemplateColumns:"150px 1fr",gap:18,alignItems:"start"}}>
                  <div style={{background:C.bg,borderRadius:7,padding:"12px",textAlign:"center"}}>
                    <div style={{fontSize:12,fontWeight:700,color:C.accent,marginBottom:5}}>{z.modality}</div>
                    <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:C.inkMid}}>{z.frequency}</div>
                    <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:C.inkLight}}>{z.duration}</div>
                  </div>
                  <div>
                    <p style={{fontSize:13,lineHeight:1.7,color:C.inkMid}}>{z.why}</p>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* SUPPLEMENTS */}
          {/* Supplements share call 4 with exercise, so when that call comes
              back unreadable the raw text is surfaced here too rather than
              leaving an empty protocol. */}
          {tab==="supplements" && (!result.supplements || result.supplements.length===0) && result.exercise?.unparsed && (
            <div className="fade"><UnreadableSection text={result.exercise.unparsed} what="Supplement protocol" truncated={result.exercise.truncated}/></div>
          )}
          {tab==="supplements" && !((!result.supplements || result.supplements.length===0) && result.exercise?.unparsed) && (
            <div className="fade">
              {!form.history.medications && <div className="warn" style={{marginBottom:14}}>⚠ Medication reconciliation not completed — review all supplement recommendations before use.</div>}
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
                {(result.supplements||[]).map((s,i)=>(
                  <div key={i} className="card">
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:6,gap:8,flexWrap:"wrap"}}>
                      <span style={{fontSize:14,fontWeight:700}}>{s.name}</span>
                      {s.interaction?.startsWith("Flag") && <span style={{fontSize:9,color:C.red,fontFamily:"'DM Mono',monospace",background:"#FFF0F0",padding:"2px 7px",borderRadius:4,border:`1px solid #F5C5C5`}}>⚠ {s.interaction}</span>}
                    </div>
                    <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:C.gold,marginBottom:6}}>{s.timing}</div>
                    <p style={{fontSize:12,lineHeight:1.6,color:C.inkMid}}>{s.rationale}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* MONITORING */}
          {tab==="monitoring" && result.followUp?.unparsed && (
            <div className="fade"><UnreadableSection text={result.followUp.unparsed} what="Monitoring schedule"/></div>
          )}
          {tab==="monitoring" && !result.followUp?.unparsed && (
            <div className="fade card">
              {[{key:"twoWeeks",label:"2 Weeks"},{key:"oneMonth",label:"1 Month"},{key:"threeMonths",label:"3 Months"},{key:"sixMonths",label:"6 Months"}].map(({key,label},i,arr)=>(
                <div key={key} style={{display:"grid",gridTemplateColumns:"90px 1fr",gap:18,padding:"14px 0",borderBottom:i<arr.length-1?`1px solid ${C.border}`:"none",alignItems:"start"}}>
                  <div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:C.accentLt,fontWeight:500,paddingTop:2}}>{label}</div>
                  <p style={{fontSize:13,lineHeight:1.65,color:C.inkMid}}>{result.followUp?.[key]}</p>
                </div>
              ))}
            </div>
          )}

        </div>
      )}
    </div>
  );
}
