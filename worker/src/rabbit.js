// Escaping the Rabbit Hole (Session 13): pick one function from a team's repo, have a student read it,
// then zoom back out. It works from the same repo slice the Auditor read, so teams sign in with their
// audit team link and enter nothing new. Routes (under /audit/, token required):
//   rabbitpick   choose a function (the Auditor's model reads the slice); stored, so the page can reload it
//   rabbitload   the team's latest pick, or a given one, without the answers
//   rabbitcheck  review a student's reading against the pick (the grader's model), then return the zoom-out
//   rabbitsignin class code + the student's Darden email (from the roster type-ahead) → a game-only key
// Nothing a student types is stored: the check is logged to the anonymous grading record like any puzzle.

import { ENGINEERING_IDEAS } from "../../site/audit/rubric.js";
import { ANTHROPIC_URL, aiBody, aiHeaders, toolInput, apiError } from "./ai.js";

export const RABBIT_PUZZLE = "s13-rabbit-hole";
const MAX_PICKS = 16;          // per team: a few each for a team of four
const MIN_LINES = 4, MAX_LINES = 60;
const CALL_CONTEXT = 60;      // lines either side of the call
const LABELS = ["What it does", "Given", "Then", "The steps", "The skip"];

// Source files only, numbered, so the AI can cite lines and the page can show them.
const SOURCE = /\.(html?|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|java|kt|swift|dart|php|gs)$/i;
const NOT_CODE = /(^|\/)(tests?|__tests__|spec|e2e|cypress|playwright)\/|\.(test|spec)\.[a-z]+$|(^|\/)(vite|webpack|rollup|babel|eslint|jest|vitest|tailwind|postcss|next|svelte)\.config\.[a-z]+$/i;

export function numbered(slice) {
  const code = slice.files.filter(f => SOURCE.test(f.path) && !NOT_CODE.test(f.path));
  const other = slice.files.filter(f => !code.includes(f));
  return [
    "FILE TREE\n" + slice.tree.join("\n"),
    "THE TEAM'S NOTES AND CONFIG (for context; don't pick from these):\n" + other.map(f => `===== ${f.path} =====\n${f.text.slice(0, 4000)}`).join("\n\n"),
    "THEIR SOURCE FILES, WITH LINE NUMBERS (pick from these):\n" + code.map(f => `===== ${f.path} =====\n` + f.text.split("\n").map((l, i) => `${i + 1}| ${l}`).join("\n")).join("\n\n"),
  ].join("\n\n");
}

// The lines the AI named, exactly as they are in the slice; or why they won't do.
export function extract(slice, p) {
  const f = slice.files.find(x => x.path === p.path);
  if (!f) return { error: `${p.path} isn't one of the files I was given` };
  const lines = f.text.split("\n");
  const cut = lines.findIndex(l => l.startsWith("… [cut: file continues]"));
  const last = cut === -1 ? lines.length : cut;
  const start = Math.round(Number(p.start_line)), end = Math.round(Number(p.end_line));
  if (!(start >= 1 && end >= start && end <= last)) return { error: `lines ${p.start_line}–${p.end_line} aren't all in ${p.path} (it has ${last} lines I can see)` };
  if (end - start + 1 < MIN_LINES || end - start + 1 > MAX_LINES) return { error: `${end - start + 1} lines; pick something ${MIN_LINES}–${MAX_LINES} lines long` };
  return { start, end, code: lines.slice(start - 1, end) };
}

const PICK_TOOL = {
  name: "pick_function",
  description: "Report the one function you picked for the student to read, your own reading of it, and the zoom-out.",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path exactly as in the slice" },
      start_line: { type: "integer" }, end_line: { type: "integer", description: "Inclusive; the whole function, signature to closing line" },
      name: { type: "string", description: "The function's name as written, or a short label if it's a block" },
      kind: { type: "string", enum: ["function", "block"] },
      why_this_one: { type: "string", description: "One sentence: why this function is worth reading for this team" },
      skip: { type: "object", description: "One call inside the function the student should NOT open", properties: {
        call: { type: "string", description: "The name as it appears in the code, e.g. validateOrder or fetch" },
        line: { type: "integer", description: "The line number where it's called" },
        expect: { type: "string", description: "What a reader can safely expect it does, from its name and what it's handed" },
        safe_because: { type: "string", description: "Why it's safe to trust it without opening it (or what would make it unsafe)" },
      }, required: ["call", "line", "expect", "safe_because"] },
      call_site: { type: "object", description: "Where the function is called, if you can see it in the slice (leave out if not)", properties: {
        path: { type: "string" }, line: { type: "integer", description: "The line with the call" },
      }, required: ["path", "line"] },
      reading: { type: "object", description: "Your own plain-language reading, which the student sees after they answer", properties: {
        does: { type: "string", description: "One sentence: what it does for the user or the app" },
        given: { type: "string", description: "What goes in: parameters, and any data it reads (state, storage, the page)" },
        then: { type: "string", description: "What comes out or changes: return value, screen, saved data, a message sent" },
        steps: { type: "array", items: { type: "string" }, description: "Three to six plain steps, in order" },
      }, required: ["does", "given", "then", "steps"] },
      zoom: { type: "object", properties: {
        story: { type: "string", description: "Which user story or part of the happy path it serves, in the team's terms" },
        mvc: { type: "string", enum: ["model", "view", "controller", "mixed"] },
        mvc_note: { type: "string", description: "One sentence on why, or what's mixed together" },
        called_by: { type: "string", description: "What calls it (file and line if you can see it), or say you couldn't see" },
        depends_on: { type: "string", description: "What it leans on: other functions, data, a library or API" },
        idea: { type: "string", enum: ENGINEERING_IDEAS },
        idea_note: { type: "string", description: "One or two sentences: the idea as it shows up in these lines, good or bad, citing a line" },
        one_level_down: { type: "string", description: "If the student wanted to go one level down, the one place worth opening next and why" },
      }, required: ["story", "mvc", "mvc_note", "called_by", "depends_on", "idea", "idea_note", "one_level_down"] },
      note: { type: "string", description: "Only if no clean function exists: say so plainly (that's a readability finding), else empty" },
    },
    required: ["path", "start_line", "end_line", "name", "kind", "why_this_one", "skip", "reading", "zoom"],
  },
};

function pickSystem() {
  return [
    "You run a reading game called Escaping the Rabbit Hole for an MBA course, Coding with GPT, at Darden. Student teams of 2–4 vibe-coded an app with AI; most aren't trained engineers. Reading code is mostly knowing what not to read: you read a function, and you trust what it calls by name and by what it's handed, instead of opening everything.",
    "Pick ONE function from the team's source files for a student to read. A good pick:",
    "- is on the happy path of the app's main user story (the thing it's for), not setup, config, styling or a test;",
    `- is ${MIN_LINES}–${MAX_LINES} lines (ideally 8–30), and someone who isn't an engineer could follow it with care;`,
    "- calls at least one other function (ideally the team's own, else a library or API call) whose name says what it does, so the student can practice not opening it;",
    "- is code the team wrote or changed, if the history or notes show they started from someone else's code.",
    "If nothing fits because the code is one long component or file, pick a contained block (kind 'block') and say so plainly in the note: that's a readability finding, not a failure.",
    "Use the exact path and line numbers shown. start_line is the first line of the function (its signature, or a comment directly above it), end_line its closing line.",
    "Write your reading in plain words for an MBA reader, about what it does for the user and the app, not line by line. In the course, 'model' means the data model (MVC); call language models 'AI'. Stories never prescribe the implementation. The engineering ideas the course teaches: " + ENGINEERING_IDEAS.join(", ") + ".",
    "If you can see where the function is called, give that line as call_site, so a student can look at what it's handed.",
    "Don't invent anything you can't see in the slice: if you can't see what calls it, say so and leave call_site out.",
    "Call the pick_function tool exactly once. Don't answer in text.",
  ].join("\n");
}

export async function rabbitPick(b, env, team, cors, { json, fetchWithRetry, randomToken }) {
  const m = await env.DB.prepare("SELECT repo_slice, doc_text FROM audit_material WHERE team_id = ?").bind(team.id).first();
  if (!m || !m.repo_slice) return json({ error: "Your team hasn't given the Auditor its repo yet. Add it on the audit page (step 2), then come back." }, 400, cors);
  const { count } = await env.DB.prepare("SELECT count(*) AS count FROM rabbit_picks WHERE team_id = ?").bind(team.id).first();
  if (count >= MAX_PICKS) return json({ error: `Your team has used all ${MAX_PICKS} picks. Use one a teammate already has: it's in the list below.` }, 429, cors);
  const slice = JSON.parse(m.repo_slice);
  const { results: prev } = await env.DB.prepare("SELECT pick FROM rabbit_picks WHERE team_id = ? ORDER BY at").bind(team.id).all();
  const taken = prev.map(r => JSON.parse(r.pick)).map(p => `${p.path} lines ${p.start}–${p.end} (${p.name})`);
  const run = await env.DB.prepare("SELECT result FROM audit_runs WHERE team_id = ? AND result IS NOT NULL ORDER BY at DESC LIMIT 1").bind(team.id).first();
  const u = run ? JSON.parse(run.result).understanding : null;
  const content = [
    `Team: ${team.name}.`,
    u ? `What the Auditor understood them to be building: ${u.building} How they'd know it worked: ${u.how_you_know}` : "",
    m.doc_text ? "Their product charter and design notes (excerpt):\n" + m.doc_text.slice(0, 8000) : "",
    taken.length ? "Already picked for this team (pick something different):\n" + taken.join("\n") : "",
    numbered(slice),
  ].filter(Boolean).join("\n\n");

  let input = null, why = "";
  for (let attempt = 0; attempt < 3 && !input; attempt++) {
    const user = attempt === 0 ? content : content + `\n\nYour last pick didn't work: ${why}. Pick again, using exact paths and line numbers from the numbered files.`;
    let res;
    try { res = await fetchWithRetry(env.ANTHROPIC_URL || ANTHROPIC_URL, { method: "POST", headers: aiHeaders(env), body: JSON.stringify(aiBody("auditor", { maxTokens: 6000, system: pickSystem(), tool: PICK_TOOL, user })) }); }
    catch { return json({ error: "I couldn't reach the AI. Try again in a minute." }, 502, cors); }
    if (!res.ok) return json({ error: "The AI is unavailable right now (" + res.status + ": " + apiError(await res.text()).slice(0, 160) + "). Try again in a minute." }, 502, cors);
    const raw = toolInput(await res.json(), "pick_function");
    const p = normalizePick(raw);
    if (!p) { why = "the reply was missing parts (" + missingParts(raw) + ")"; continue; }
    const x = extract(slice, p);
    if (x.error) { why = x.error; continue; }
    input = { ...p, start: x.start, end: x.end, code: x.code };
  }
  if (!input) return json({ error: "I couldn't settle on a function this time (" + why + "). Try again." }, 502, cors);

  // The skip has to be a call that's really in these lines; if it isn't, the page leaves that question out.
  const s = input.skip || {};
  const callName = String(s.call || "").replace(/\(.*$/, "").trim();
  const shortName = callName.split(".").pop();
  const atLine = Number(s.line) - input.start;
  const hit = !shortName ? -1 : (input.code[atLine] && input.code[atLine].includes(shortName) ? atLine : input.code.findIndex(l => l.includes(shortName)));
  const skip = hit === -1 ? null : { call: shortName, line: input.start + hit, expect: String(s.expect || ""), safe_because: String(s.safe_because || "") };
  const pick = {
    path: input.path, start: input.start, end: input.end, code: input.code, name: String(input.name || ""),
    kind: input.kind === "block" ? "block" : "function", why_this_one: String(input.why_this_one || ""), note: String(input.note || ""),
    skip, reading: { does: String(input.reading.does || ""), given: String(input.reading.given || ""), then: String(input.reading.then || ""), steps: (Array.isArray(input.reading.steps) ? input.reading.steps : []).slice(0, 8).map(String) },
    zoom: Object.fromEntries(Object.entries(input.zoom).map(([k, v]) => [k, String(v || "")])),
    call_site: callSite(slice, input.call_site),
  };
  const id = randomToken().slice(0, 12), at = new Date().toISOString();
  await env.DB.prepare("INSERT INTO rabbit_picks (id, team_id, at, pick) VALUES (?, ?, ?, ?)").bind(id, team.id, at, JSON.stringify(pick)).run();
  await logAction(env, team, "pick", id);
  return json({ pick: forPage(id, at, pick), ...(await picksLeft(env, team)) }, 200, cors);
}

// Some replies put a nested object in as a JSON string, and now and then as the tool-call markup itself
// (<parameter name="does">…). Read all three.
export function unstring(v) {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch {}
  if (v.includes("<parameter name=")) {
    const o = {}, re = /<parameter name="([\w-]+)">([\s\S]*?)(?=<\/parameter>|<parameter name=|$)/g; let m;
    while ((m = re.exec(v))) o[m[1]] = unstring(m[2].trim());
    if (Object.keys(o).length) return o;
  }
  return v;
}
const isObj = v => v && typeof v === "object" && !Array.isArray(v);

// The AI's reply, made whole. Nested parts can arrive as JSON strings or leaked tool-call markup (unstring),
// and sometimes the AI closes a nested object early, leaving its remaining fields at the top level: collect
// them back. Returns null if the reading or zoom-out is still incomplete, so the caller can ask again.
const NESTED = {
  reading: ["does", "given", "then", "steps"],
  zoom: ["story", "mvc", "mvc_note", "called_by", "depends_on", "idea", "idea_note", "one_level_down"],
  skip: ["call", "line", "expect", "safe_because"],
  call_site: ["path", "line"],
};
export function normalizePick(raw) {
  if (!isObj(raw)) return null;
  const p = { ...raw };
  for (const k of Object.keys(NESTED)) p[k] = unstring(p[k]);
  for (const [k, fields] of Object.entries(NESTED)) {
    if (k === "call_site" || (k === "skip" && !isObj(p.skip) && p.call == null)) continue;
    if (!isObj(p[k])) p[k] = {};
    for (const f of fields) {
      const v = p[k][f];
      if ((v == null || v === "") && p[f] != null && p[f] !== "") p[k][f] = unstring(p[f]);
      else if (typeof v === "string") p[k][f] = unstring(v);
    }
  }
  const st = p.reading.steps;
  p.reading.steps = Array.isArray(st) ? st.map(String) : typeof st === "string" ? st.split(/\n+/).map(x => x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(Boolean) : [];
  return missingParts(p) ? null : p;
}
function missingParts(p) {
  if (!isObj(p)) return "no reply";
  const r = isObj(p.reading) ? p.reading : {}, z = isObj(p.zoom) ? p.zoom : {};
  const miss = [...["does", "given", "then"].filter(f => !r[f]), ...(Array.isArray(r.steps) && r.steps.length >= 2 ? [] : ["steps"]),
    ...["story", "mvc", "called_by", "depends_on", "idea", "idea_note", "one_level_down"].filter(f => !z[f])];
  return miss.join(", ");
}

// The lines around where the function is called (the page shows them in a scroll box, centered on the call), if the AI found it in the slice.
export function callSite(slice, c) {
  if (!isObj(c)) return null;
  const f = slice.files.find(x => x.path === c.path); const n = Math.round(Number(c.line));
  if (!f || !(n >= 1)) return null;
  const lines = f.text.split("\n"); const cut = lines.findIndex(l => l.startsWith("… [cut: file continues]"));
  const last = cut === -1 ? lines.length : cut;
  if (n > last) return null;
  const start = Math.max(1, n - CALL_CONTEXT), end = Math.min(last, n + CALL_CONTEXT);
  return { path: c.path, line: n, start, code: lines.slice(start - 1, end) };
}

// What the page sees before the student answers: the code and the question, not the readings.
function forPage(id, at, p) {
  return { id, at, path: p.path, start: p.start, end: p.end, code: p.code, name: p.name, kind: p.kind, note: p.note, skip: p.skip ? { call: p.skip.call, line: p.skip.line } : null, call_site: p.call_site || null };
}
async function picksLeft(env, team) {
  const { results } = await env.DB.prepare("SELECT id, at, pick FROM rabbit_picks WHERE team_id = ? ORDER BY at").bind(team.id).all();
  return { picks: results.map(r => { const p = JSON.parse(r.pick); return { id: r.id, at: r.at, path: p.path, start: p.start, end: p.end, name: p.name }; }), left: Math.max(0, MAX_PICKS - results.length) };
}

export async function rabbitLoad(b, env, team, cors, { json }) {
  const m = await env.DB.prepare("SELECT repo_slice IS NOT NULL AS has_repo FROM audit_material WHERE team_id = ?").bind(team.id).first();
  const row = b.id
    ? await env.DB.prepare("SELECT * FROM rabbit_picks WHERE id = ? AND team_id = ?").bind(String(b.id), team.id).first()
    : null;
  if (row) await logAction(env, team, "open", row.id);
  return json({ team: { name: team.name, repo_url: team.repo_url, has_repo: !!(m && m.has_repo) }, who: team._who || null, pick: row ? forPage(row.id, row.at, JSON.parse(row.pick)) : null, ...(await picksLeft(env, team)) }, 200, cors);
}

export async function rabbitCheck(b, env, team, cors, { json, fetchWithRetry }) {
  const row = await env.DB.prepare("SELECT * FROM rabbit_picks WHERE id = ? AND team_id = ?").bind(String(b.id || ""), team.id).first();
  if (!row) return json({ error: "That pick isn't here any more. Pick again." }, 404, cors);
  const p = JSON.parse(row.pick);
  const a = b.answers || {};
  const labels = p.skip ? LABELS : LABELS.slice(0, 4);
  const items = labels.map(l => ({ label: l, answer: String(a[l] || "").slice(0, 1500) }));
  if (items.every(i => !i.answer.trim())) return json({ error: "Write your reading first." }, 400, cors);
  const code = p.code.map((l, i) => `${p.start + i}| ${l}`).join("\n");
  const system = [
    "You review a student's reading of one function from their own team's app, for an MBA course on coding with AI at Darden. Most students aren't trained engineers. You are not grading; you are telling them where their reading holds up and where it's thin. Be lenient on wording and terms, strict on engagement with these lines.",
    "How to judge:",
    "1. What it does: one sentence on what the function does for the user or the app. Plain words are better than jargon. A line-by-line description of the code, or a guess with no connection to these lines, is thin.",
    "2. Given: the main inputs: its parameters, and any data it reads (app state, storage, the page, a request). Missing a minor one is fine; missing the main one is thin.",
    "3. Then: what comes out or changes: the return value, what the user sees, data saved, a call or message sent. Side effects count.",
    "4. The steps: three or more plain steps, in order, covering the main path through the function (branches can be one step: 'if X, it does Y'). It needn't mention every line. Repeating 'what it does' in other words is thin.",
    p.skip ? `5. The skip: the student was told NOT to open ${p.skip.call}() (called on line ${p.skip.line}) and asked what they expect it does from its name and what it's handed. It passes if the expectation follows from the name and the arguments. It's fine if a detail is off; the point is reasoning from the outside. Blank, or 'I don't know', is thin.` : "",
    "Here are the lines and your own reading of them, for reference (the student sees your reading after this):",
    `${p.path}, lines ${p.start}–${p.end}:\n${code}`,
    `Your reading. Does: ${p.reading.does} Given: ${p.reading.given} Then: ${p.reading.then} Steps: ${p.reading.steps.join(" / ")}` + (p.skip ? ` Skip: ${p.skip.expect}` : ""),
    "Give one verdict per item, in this order: " + labels.join(", ") + ". 'ok' means the answer engages with these lines as above; 'thin' means something is missing. The note is one sentence, under 25 words, that says what is missing or what was well seen. Be plain and specific; do not restate the student's text.",
    "Then one sentence of summary, under 30 words.",
    "Report through the report_review tool.",
  ].filter(Boolean).join("\n");
  const tool = { name: "report_review", description: "Report one verdict per item, in order, and a one-sentence summary.", input_schema: { type: "object", properties: {
    results: { type: "array", items: { type: "object", properties: { label: { type: "string" }, verdict: { type: "string", enum: ["ok", "thin"] }, note: { type: "string" } }, required: ["label", "verdict", "note"] } },
    summary: { type: "string" } }, required: ["results", "summary"] } };
  let res;
  try { res = await fetchWithRetry(env.ANTHROPIC_URL || ANTHROPIC_URL, { method: "POST", headers: aiHeaders(env), body: JSON.stringify(aiBody("grader", { maxTokens: 1500, system, tool, user: "Student's reading (JSON):\n" + JSON.stringify(items) })) }); }
  catch { await logGrade(env, null, "network"); return json({ error: "Grader unavailable (network). Try again in a minute." }, 502, cors); }
  if (!res.ok) { await logGrade(env, null, "api " + res.status); return json({ error: "Grader unavailable (" + res.status + "). Try again in a minute." }, 502, cors); }
  const parsed = toolInput(await res.json(), "report_review");
  if (!parsed) { await logGrade(env, null, "unreadable"); return json({ error: "The grader returned something unreadable. Try again." }, 502, cors); }
  const got = Array.isArray(parsed.results) ? parsed.results : [];
  const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const results = labels.map((l, i) => {
    const r = got.find(x => x && norm(x.label) === norm(l)) || got[i];
    return r ? { label: l, verdict: String(r.verdict).toLowerCase() === "ok" ? "ok" : "thin", note: String(r.note || "") } : { label: l, verdict: "thin", note: "No comment returned for this item." };
  });
  await logGrade(env, results, null);
  await logAction(env, team, "check", row.id, results.filter(r => r.verdict === "ok").length, results.length);
  return json({ results, summary: String(parsed.summary || ""), reading: p.reading, skip: p.skip, zoom: p.zoom, why_this_one: p.why_this_one }, 200, cors);
}

// The anonymous grading record, as for every puzzle: which puzzle, when, each item's verdict. Nothing typed.
async function logGrade(env, results, error) {
  try {
    await env.DB.prepare("INSERT INTO grades (at, puzzle, items, ok, verdicts, error) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(new Date().toISOString(), RABBIT_PUZZLE, results ? results.length : null, results ? results.filter(r => r.verdict === "ok").length : null,
        results ? JSON.stringify(results.map(r => ({ label: r.label, verdict: r.verdict }))) : null, error).run();
  } catch {}
}

// ---------- sign-in: class code, then your name ----------
// Finds the audit team the student is on. If they were never added to it, falls back on their class team
// (the Team column of the roster): the audit team that has the most of their classmates on it.
export async function rabbitSignin(b, env, cors, { json, randomToken, sha256, classCodeOk, normEmail }) {
  if (!classCodeOk(b, env)) return json({ error: "Wrong class code." }, 401, cors);
  const email = normEmail(b.email);
  const me = await env.DB.prepare("SELECT email, team FROM roster WHERE email = ?").bind(email).first();
  if (!me) return json({ error: "I can't find you on the class roster." }, 404, cors);
  const { results: teams } = await env.DB.prepare("SELECT id, name, members FROM audit_teams ORDER BY name").all();
  let mine = teams.filter(t => JSON.parse(t.members).some(m => m.email === email));
  if (!mine.length && me.team) {
    const { results: mates } = await env.DB.prepare("SELECT email FROM roster WHERE team = ? AND email != ?").bind(me.team, email).all();
    const set = new Set(mates.map(m => m.email));
    let best = null, n = 0;
    for (const t of teams) { const k = JSON.parse(t.members).filter(m => set.has(m.email)).length; if (k > n) { best = t; n = k; } }
    if (best) mine = [best];
  }
  // No audit team yet: make one for their class team (the game asks for the repo once). The audit page takes
  // it over if the team starts the audit later (createTeam adopts teams the game made).
  if (!mine.length && me.team) mine = [await gameTeam(env, me.team, email, randomToken, sha256)];
  if (!mine.length) return json({ error: "I can't find you on a team. Ask your instructor to add you to your team, then try again." }, 404, cors);
  // Instructors can be on several teams: they choose.
  if (mine.length > 1 && !b.team_id) return json({ choose: mine.map(t => ({ id: t.id, name: t.name })) }, 200, cors);
  const team = b.team_id ? mine.find(t => t.id === b.team_id) : mine[0];
  if (!team) return json({ error: "That isn't one of your teams." }, 400, cors);
  const token = randomToken();
  await env.DB.prepare("INSERT INTO rabbit_sessions (token_hash, team_id, email, at) VALUES (?, ?, ?, ?)").bind(await sha256(token), team.id, email, new Date().toISOString()).run();
  return json({ session: token, team: { name: team.name } }, 200, cors);
}

export async function rabbitTeam(env, token, sha256) {
  if (!token || typeof token !== "string" || token.length > 100) return null;
  const s = await env.DB.prepare("SELECT team_id, email FROM rabbit_sessions WHERE token_hash = ?").bind(await sha256(token)).first();
  if (!s) return null;
  const team = await env.DB.prepare("SELECT * FROM audit_teams WHERE id = ?").bind(s.team_id).first();
  return team ? { ...team, _who: s.email } : null;
}

// Participation: one row per pick, opened pick and check by a student signed in by name.
async function logAction(env, team, action, pickId, ok = null, items = null) {
  if (!team._who) return;
  try {
    await env.DB.prepare("INSERT INTO rabbit_log (at, email, team_id, pick_id, action, ok, items) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(new Date().toISOString(), team._who, team.id, pickId, action, ok, items).run();
  } catch {}
}

// The instructor's participation report: every student on the roster, with when they played.
export async function rabbitReport(b, env, cors, { json }) {
  if (!env.INSTRUCTOR_CODE || String(b.code || "").trim() !== env.INSTRUCTOR_CODE) return json({ error: "Wrong instructor code." }, 401, cors);
  const { results: people } = await env.DB.prepare("SELECT email, first, last, preferred, team FROM roster WHERE (role IS NULL OR role != 'instructor') AND email NOT LIKE 'test.%' ORDER BY last, first").all();
  const { results: log } = await env.DB.prepare("SELECT l.*, t.name AS team_name FROM rabbit_log l LEFT JOIN audit_teams t ON t.id = l.team_id ORDER BY l.at").all();
  const by = new Map();
  for (const r of log) { if (!by.has(r.email)) by.set(r.email, []); by.get(r.email).push(r); }
  const students = people.map(p => {
    const rows = by.get(p.email) || [], checks = rows.filter(r => r.action === "check");
    const best = checks.reduce((m, r) => (m && m.ok / m.items >= r.ok / r.items) ? m : r, null);
    return { email: p.email, name: `${p.preferred || p.first} ${p.last}`.trim(), class_team: p.team || "", audit_team: rows.length ? rows[rows.length - 1].team_name : "",
      first_at: rows.length ? rows[0].at : null, last_at: rows.length ? rows[rows.length - 1].at : null,
      picks: rows.filter(r => r.action === "pick").length, checks: checks.length, best: best ? `${best.ok} of ${best.items}` : "",
      first_check_at: checks.length ? checks[0].at : null };
  });
  return json({ students }, 200, cors);
}

async function gameTeam(env, classTeam, email, randomToken, sha256) {
  const { results: rows } = await env.DB.prepare("SELECT email, first, last, preferred FROM roster WHERE team = ? AND (role IS NULL OR role != 'instructor') ORDER BY last, first").bind(classTeam).all();
  const members = rows.map(r => ({ email: r.email, name: `${r.preferred && r.preferred !== r.first ? r.preferred : r.first} ${r.last}`, google: r.email }));
  const id = randomToken().slice(0, 12), now = new Date().toISOString();
  await env.DB.prepare("INSERT INTO audit_teams (id, token_hash, name, project_type, created_at, created_by, members, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)")
    .bind(id, await sha256(randomToken()), classTeam.slice(0, 60), now, "game:" + email, JSON.stringify(members), now).run();
  return { id, name: classTeam.slice(0, 60), members: JSON.stringify(members) };
}
