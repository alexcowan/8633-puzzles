// Runs the real worker locally (wrangler dev, local D1 and KV) against the fake Anthropic API.
// npm run test:worker
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { startFakeAnthropic } from "./fake-anthropic.mjs";

const W = path.resolve(import.meta.dirname, "../worker");
const PORT = 8799, FAKE = 9911, ORIGIN = "https://alexcowan.github.io";
const BASE = `http://127.0.0.1:${PORT}`;
const PERSIST = fs.mkdtempSync("/tmp/cwg-wrangler-");
const env = { ...process.env, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", WRANGLER_SEND_METRICS: "false", CI: "true" };
const wr = (...a) => execFileSync("npx", ["wrangler", ...a, "--persist-to", PERSIST], { cwd: W, env, stdio: ["ignore", "pipe", "pipe"] }).toString();
let dev, fake;

before(async () => {
  fake = await startFakeAnthropic(FAKE);
  fs.writeFileSync(path.join(W, ".dev.vars"), `ANTHROPIC_API_KEY=test\nCLASS_CODE=class123\nINSTRUCTOR_CODE=prof456\nANTHROPIC_URL=http://127.0.0.1:${FAKE}/v1/messages\n`);
  wr("d1", "migrations", "apply", "cwg", "--local");
  // Two comments posted before the move to D1, still in KV.
  wr("kv", "key", "put", "c:pipeline", JSON.stringify([{ id: "old00001", i: "AC", t: "First!", at: "2026-10-30T10:00:00.000Z" }, { id: "old00002", i: "MM", t: "Second", at: "2026-10-30T11:00:00.000Z" }]), "--binding", "COMMENTS", "--local");
  dev = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--persist-to", PERSIST, "--ip", "127.0.0.1"], { cwd: W, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = ""; dev.stdout.on("data", d => log += d); dev.stderr.on("data", d => log += d);
  for (let i = 0; i < 120; i++) {
    try { await fetch(BASE + "/comments?term=x", { headers: { Origin: ORIGIN } }); return; } catch { await new Promise(r => setTimeout(r, 500)); }
  }
  throw new Error("wrangler dev didn't start:\n" + log);
});
after(() => { try { process.kill(-dev.pid, "SIGTERM"); } catch {} dev?.stdout.destroy(); dev?.stderr.destroy(); fake?.server.close(); fs.rmSync(path.join(W, ".dev.vars"), { force: true }); });

const post = (p, body, origin = ORIGIN) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", Origin: origin }, body: JSON.stringify(body) });
const grade = (extra = {}) => post("/grade", { puzzle: "s4-price", code: "class123", answers: { items: [{ label: "The Then", text: "x" }, { label: "The assumption", text: "y" }, { label: "The commit", text: "z" }] }, ...extra });

test("grade: one verdict per item, in order", async () => {
  const r = await grade(); assert.equal(r.status, 200);
  const d = await r.json();
  assert.deepEqual(d.results.map(x => [x.label, x.verdict]), [["The Then", "ok"], ["The assumption", "ok"], ["The commit", "ok"]]);
  assert.match(fake.state.last.system, /Bug: w/); // the s4-price answer key went to the model
});
test("grade: wrong class code, unknown puzzle, wrong origin", async () => {
  assert.equal((await grade({ code: "nope" })).status, 401);
  assert.equal((await grade({ puzzle: "s9-nothing" })).status, 400);
  assert.equal((await post("/grade", {}, "https://evil.example")).status, 403);
});
test("grade: a busy API is retried, then succeeds", async () => {
  await fetch(`http://127.0.0.1:${FAKE}/control`, { method: "POST", body: JSON.stringify({ fail: 2, status: 529 }) });
  const r = await grade(); assert.equal(r.status, 200);
  assert.equal(fake.state.calls, 3);
});
test("grade: still busy after two retries is a 502 the page can show", async () => {
  await fetch(`http://127.0.0.1:${FAKE}/control`, { method: "POST", body: JSON.stringify({ fail: 5, status: 429 }) });
  const r = await grade(); assert.equal(r.status, 502);
  assert.match((await r.json()).error, /Grader unavailable \(429\)/);
  await fetch(`http://127.0.0.1:${FAKE}/control`, { method: "POST", body: "{}" });
});
test("comments: old KV comments come across once, in order", async () => {
  const d = await (await fetch(BASE + "/comments?term=pipeline", { headers: { Origin: ORIGIN } })).json();
  assert.deepEqual(d.comments.map(c => c.id), ["old00001", "old00002"]);
  const again = await (await fetch(BASE + "/comments?term=pipeline", { headers: { Origin: ORIGIN } })).json();
  assert.equal(again.comments.length, 2);
});
test("comments: 20 students posting at once all land", async () => {
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => post("/comments", { term: "oneoh", check: "8633", initials: "S" + String.fromCharCode(65 + i), text: "comment " + i })));
  assert.ok(rs.every(r => r.status === 200));
  const d = await (await fetch(BASE + "/comments?term=oneoh", { headers: { Origin: ORIGIN } })).json();
  assert.equal(d.comments.length, 20);
  assert.deepEqual(Object.keys(d.comments[0]).sort(), ["at", "i", "id", "t"]);
});
test("comments: checks and instructor delete", async () => {
  assert.equal((await post("/comments", { term: "oneoh", check: "1234", initials: "AB", text: "x" })).status, 401);
  assert.equal((await post("/comments", { term: "oneoh", check: "8633", initials: "ABCDE", text: "x" })).status, 400);
  assert.equal((await post("/comments", { term: "oneoh", check: "8633", initials: "AB", text: "x".repeat(601) })).status, 413);
  assert.equal((await post("/comments", { term: "Bad Term", check: "8633", initials: "AB", text: "x" })).status, 400);
  const list = (await (await fetch(BASE + "/comments?term=oneoh", { headers: { Origin: ORIGIN } })).json()).comments;
  assert.equal((await post("/comments/delete", { term: "oneoh", id: list[0].id, code: "wrong" })).status, 401);
  const d = await (await post("/comments/delete", { term: "oneoh", id: list[0].id, code: "prof456" })).json();
  assert.equal(d.comments.length, 19);
});
test("stats: the grading record counts checks, errors and ok rates, and nothing personal", async () => {
  assert.equal((await post("/stats", { code: "nope" })).status, 401);
  const d = await (await post("/stats", { code: "prof456", days: 7 })).json();
  const p = d.puzzles.find(x => x.puzzle === "s4-price");
  assert.equal(p.checks, 3); // two good grades, one that stayed busy (wrong code / unknown puzzle aren't logged)
  assert.equal(p.errors, 1);
  assert.deepEqual(p.items.map(i => [i.label, i.ok, i.n]), [["The Then", 2, 2], ["The assumption", 2, 2], ["The commit", 2, 2]]);
  const rows = JSON.parse(wr("d1", "execute", "cwg", "--local", "--json", "--command", "SELECT * FROM grades"));
  const cols = Object.keys(rows[0].results[0]).sort();
  assert.deepEqual(cols, ["at", "error", "items", "ok", "puzzle", "verdicts"]);
});

// ---------------- Mid-quarter quiz ----------------
import { QUIZ, gradeQuiz, isJustChecking } from "../worker/src/quiz.js";
const BEST = { "p1-gwt": "b", "p1-steps": "b", "p1-mvc": "a", "p1-scenario": "a", "p1-data": "d", "p1-depdir": "a", "p1-ai": "a",
  "p2-stackpipe": "a", "p2-pyramid": "a", "p2-f": "c", "p2-integration": "a", "p2-niche": "a", "p2-verify": "a" };
const perfect = () => ({ ...Object.fromEntries(Object.entries(BEST).map(([k, v]) => [k, { pick: v }])),
  "p1-devtools": { element: "span.price", winner: ".promo .price parts.css:110", loser: ".catalog-part .price" },
  "p1-console": { predict: "b", paste: "112.00 string true" } });

test("quiz key: every page option has an explanation, and the best answers score full marks", () => {
  for (const q of QUIZ) if (q.type === "mc") for (const o of ["a", "b", "c", "d"]) assert.ok(q.explain[o], `${q.id} option ${o}`);
  const r = gradeQuiz(perfect());
  assert.equal(r.of, 15); assert.equal(r.score, 15);
  assert.deepEqual(r.grid.map(g => g.part + g.level).sort(), ["1A", "1F", "1S", "2A", "2F", "2S"]);
});
test("quiz key: partial credit, and the hands-on items aren't fussy", () => {
  const a = perfect();
  a["p1-mvc"] = { pick: "b" };                                                           // reasonable alternative
  a["p1-devtools"] = { element: "<span class=\"price\">", winner: "", loser: ".catalog-part .price" }; // one of two scored; bonus doesn't count
  a["p1-console"] = { predict: "a", paste: "  '112.00'  'string' true  VM123:2" };        // wrong prediction, messy paste
  const it = Object.fromEntries(gradeQuiz(a).items.map(i => [i.id, i]));
  assert.equal(it["p1-mvc"].credit, 0.5);
  assert.equal(it["p1-devtools"].credit, 0.5); assert.match(it["p1-devtools"].explain, /Bonus: right/);
  assert.equal(it["p1-console"].credit, 1); assert.equal(it["p1-console"].prediction, false);
  assert.equal(gradeQuiz({ "p1-console": { paste: "112.00" } }).items.find(i => i.id === "p1-console").credit, 0);
  assert.equal(gradeQuiz({ "p1-devtools": { loser: ".promo .price" } }).items.find(i => i.id === "p1-devtools").credit, 0);
});
test("quiz key: Just Checking", () => {
  assert.ok(isJustChecking("Just", "Checking")); assert.ok(isJustChecking(" just ", "checking!"));
  assert.ok(!isJustChecking("Justin", "Checkley"));
});
test("quiz: saves a named attempt and returns the grid; missing name is refused; no class code needed", async () => {
  assert.equal((await post("/quiz", { first: "A", last: "", answers: {} })).status, 400);
  const r = await post("/quiz", { first: "Ada", last: "Lovelace", answers: perfect() });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.score, 15); assert.equal(d.justChecking, false); assert.ok(d.items.every(i => i.explain));
  const jc = await (await post("/quiz", { first: "Just", last: "Checking", answers: {} })).json();
  assert.equal(jc.justChecking, true); assert.equal(jc.score, 0);
  const rows = JSON.parse(wr("d1", "execute", "cwg", "--local", "--json", "--command", "SELECT first, last, just_checking, score, of FROM quiz_attempts ORDER BY at"))[0].results;
  assert.deepEqual(rows, [{ first: "Ada", last: "Lovelace", just_checking: 0, score: 15, of: 15 }, { first: "Just", last: "Checking", just_checking: 1, score: 0, of: 15 }]);
});

// ---------- the Vibe Code Audit ----------
const PDF = Buffer.from("%PDF-1.4\n% a tiny stand-in\n").toString("base64");
test("audit: team setup from the roster, private link, materials, two rounds, instructor results", async () => {
  wr("d1", "execute", "cwg", "--local", "--command",
    "INSERT INTO roster (email, first, last, preferred) VALUES ('aaa1x@darden.virginia.edu','Clyde','Bowie','Findley'),('bbb2y@darden.virginia.edu','Julia','Boyer','Julia'),('ccc3z@darden.virginia.edu','Ada','Lovelace','Ada')");
  // The class code gates the roster.
  assert.equal((await post("/audit/roster", { code: "nope", q: "find" })).status, 401);
  // The page checks the code with an empty query before showing the rest of the form.
  assert.equal((await post("/audit/roster", { code: "nope", q: "" })).status, 401);
  assert.deepEqual(await (await post("/audit/roster", { code: "class123", q: "" })).json(), { people: [] });
  const found = await (await post("/audit/roster", { code: "class123", q: "findley" })).json();
  assert.deepEqual(found.people, [{ email: "aaa1x@darden.virginia.edu", name: "Findley Bowie" }]);
  // Someone off the roster is refused.
  assert.equal((await post("/audit/team", { code: "class123", me: "x@darden.virginia.edu", name: "T" })).status, 400);
  const made = await (await post("/audit/team", { code: "class123", me: "AAA1X@darden.virginia.edu", members: ["bbb2y@darden.virginia.edu"], name: "Parts Pals", project_type: "de novo" })).json();
  assert.ok(made.token && made.token.length >= 20);
  assert.deepEqual(made.team.members.map(m => m.name), ["Findley Bowie", "Julia Boyer"]);
  // Nobody on two teams.
  assert.equal((await post("/audit/team", { code: "class123", me: "ccc3z@darden.virginia.edu", members: ["bbb2y@darden.virginia.edu"], name: "Other" })).status, 409);
  // Except instructors, who can be on as many teams as they like.
  wr("d1", "execute", "cwg", "--local", "--command", "UPDATE roster SET role = 'instructor' WHERE email = 'ccc3z@darden.virginia.edu'");
  assert.equal((await post("/audit/team", { code: "class123", me: "ccc3z@darden.virginia.edu", name: "Test 1" })).status, 200);
  assert.equal((await post("/audit/team", { code: "class123", me: "ccc3z@darden.virginia.edu", name: "Test 2" })).status, 200);
  const token = made.token;
  assert.equal((await post("/audit/load", { token: "bad" })).status, 401);
  // Can't run without material.
  assert.equal((await post("/audit/run", { token })).status, 400);
  // Google address for sharing; blank means no doc for that person.
  const saved = await (await post("/audit/save", { token, deployed_url: "parts.example.com", members: [{ email: "aaa1x@darden.virginia.edu", google: "findley@gmail.com" }, { email: "bbb2y@darden.virginia.edu", google: "" }] })).json();
  assert.equal(saved.team.deployed_url, "https://parts.example.com");
  assert.deepEqual(saved.team.members.map(m => m.google), ["findley@gmail.com", ""]);
  // A ZIP the page unpacked: secrets and dependencies never make the slice.
  const z = await (await post("/audit/zip", { token, git_log: "abc first commit", files: [
    { path: "README.md", text: "# Parts" }, { path: "app.js", text: "console.log(1)" }, { path: ".env", text: "KEY=secret" }, { path: "node_modules/x/index.js", text: "x" }, { path: "logo.png" },
  ] })).json();
  assert.deepEqual(z.material.repo.files, ["README.md", "app.js"]);
  assert.equal(z.team.repo_access, "zip");
  assert.equal((await post("/audit/doc", { token, pdf: "bm90IGEgcGRm" })).status, 400);
  // Only a Google Sheet or Doc link (or a PDF) is accepted as the audit sheet.
  assert.equal((await post("/audit/doc", { token, doc_url: "https://example.com/notes" })).status, 400);
  const d = await (await post("/audit/doc", { token, pdf: PDF, filename: "audit.pdf" })).json();
  assert.equal(d.material.doc.source, "pdf");
  // Round 1: a report with the Top 10 first, a status per question, one follow-up.
  const r1 = await (await post("/audit/run", { token, stage: "checkin" })).json();
  assert.equal(r1.run.round, 1);
  assert.equal(r1.run.result.top10.length, 10);
  assert.equal(r1.run.result.questions.length, 14);
  assert.equal(r1.run.result.requests.length, 1);
  const sent = fake.state.last;
  assert.equal(sent.model, "claude-sonnet-5-5");
  assert.ok(sent.messages[0].content.some(c => c.type === "document"));
  assert.ok(!JSON.stringify(sent).includes("KEY=secret"));
  const c = r1.run.result.counts; assert.equal(c.good + c.work + c.missing, 14);
  // The report says back the design intent, and every item says why it matters; no previous run, so no since_last.
  assert.equal(r1.run.result.understanding.testable, true);
  assert.ok(r1.run.result.top10.every(t => t.why));
  assert.deepEqual(r1.run.result.since_last, []);
  assert.equal(typeof r1.run.result.provisional, "boolean");
  // Round 2: answers go back, no more requests.
  const r2 = await (await post("/audit/run", { token, stage: "checkin", answers: [{ id: "B4", ask: "Show me where matching happens.", answer: "app.js line 3" }] })).json();
  assert.equal(r2.run.round, 2); assert.equal(r2.run.result.requests.length, 0);
  assert.match(JSON.stringify(fake.state.last.messages), /app\.js line 3/);
  // Round 2 is credited against the run before round 1: none here.
  assert.deepEqual(r2.run.result.since_last, []);
  // A later fresh run sees the previous Top 10 and credits progress.
  const r3 = await (await post("/audit/run", { token, stage: "checkin" })).json();
  assert.match(JSON.stringify(fake.state.last.messages), /YOUR PREVIOUS TOP 10/);
  assert.equal(r3.run.result.since_last.length, 10); assert.equal(r3.run.result.since_last[0].status, "done");
  // Ask about this: answered, stored, counted.
  assert.equal((await post("/audit/ask", { token, run_id: r3.run.id, item: 0, question: "" })).status, 400);
  const asked = await (await post("/audit/ask", { token, run_id: r3.run.id, item: 2, question: "Why does this matter?" })).json();
  assert.match(asked.ask.answer, /ground truth/); assert.equal(asked.left, 9);
  assert.equal(fake.state.last.model, "claude-haiku-5-5");
  const loaded = await (await post("/audit/load", { token })).json();
  assert.equal(loaded.asks.length, 1); assert.equal(loaded.limits.asks, 10);
  // Reset is for instructor test teams only.
  assert.equal((await post("/audit/reset", { token })).status, 403);
  assert.equal((await post("/audit/pingai", { token })).status, 403);
  const test1 = await (await post("/audit/team", { code: "class123", me: "ccc3z@darden.virginia.edu", name: "Test 3" })).json();
  await post("/audit/save", { token: test1.token, deployed_url: "x.example.com" });
  await post("/audit/doc", { token: test1.token, pdf: PDF, filename: "a.pdf" });
  await post("/audit/run", { token: test1.token, stage: "checkin" });
  const wiped = await (await post("/audit/reset", { token: test1.token })).json();
  assert.equal(wiped.runs.length, 0); assert.equal(wiped.material.doc, null); assert.equal(wiped.team.deployed_url, null);
  assert.equal(wiped.team.name, "Test 3");
  assert.equal((await post("/audit/load", { token: test1.token })).status, 200);
  const ping = await post("/audit/pingai", { token: test1.token });
  assert.equal(ping.status, 200);
  assert.deepEqual((await ping.json()).checks.map(c => [c.kind, c.ok]), [["auditor", true], ["grader", true]]);
  // A new link replaces the old one.
  const { token: t2 } = await (await post("/audit/relink", { token })).json();
  assert.equal((await post("/audit/load", { token })).status, 401);
  assert.equal((await post("/audit/load", { token: t2 })).status, 200);
  // Instructor view.
  assert.equal((await post("/audit/results", { code: "class123" })).status, 401);
  const res = await (await post("/audit/results", { code: "prof456" })).json();
  const pals = res.teams.find(t => t.name === "Parts Pals"); assert.ok(res.teams.every(t => t.members.some(m => m.email !== "ccc3z@darden.virginia.edu"))); assert.equal(pals.latest.round, 1); assert.equal(pals.asks.length, 1);
  assert.ok(pals.pct > 0 && pals.pct <= 100);
  assert.ok(pals.reports.length >= 2 && pals.reports.every(r => r.result));
  // Class team list: only with the instructor code; every class team shows, matched to its audit team.
  assert.equal((await post("/audit/classteams", { code: "class123", teams: { "aaa1x@darden.virginia.edu": "Pals" } })).status, 401);
  const set = await (await post("/audit/classteams", { code: "prof456", teams: { "AAA1X@darden.virginia.edu": "Pals", "nobody@darden.virginia.edu": "Ghosts" } })).json();
  assert.equal(set.updated, 1); assert.deepEqual(set.missing, ["nobody@darden.virginia.edu"]);
  const res2 = await (await post("/audit/results", { code: "prof456" })).json();
  assert.deepEqual(res2.class_teams.map(c => [c.name, c.audit_team]), [["Pals", "Parts Pals"]]);
  assert.ok(res2.unassigned.some(m => m.email === "bbb2y@darden.virginia.edu"));
  // A lost team link: the instructor issues a new one by team name; the new one works.
  assert.equal((await post("/audit/teamlink", { code: "class123", name: "Parts Pals" })).status, 401);
  assert.equal((await post("/audit/teamlink", { code: "prof456", name: "No Such Team" })).status, 404);
  const nl = await (await post("/audit/teamlink", { code: "prof456", name: "parts pals" })).json();
  assert.ok(nl.token);
  assert.equal((await (await post("/audit/load", { token: nl.token })).json()).team.name, "Parts Pals");
});

// ---------- Escaping the Rabbit Hole (reads the repo slice the audit already has) ----------
test("rabbit: pick from the team's repo (with one retry), reload it, check a reading, then zoom out", async () => {
  wr("d1", "execute", "cwg", "--local", "--command", "INSERT INTO roster (email, first, last) VALUES ('ddd4w@darden.virginia.edu','Grace','Hopper')");
  const { token } = await (await post("/audit/team", { code: "class123", me: "ddd4w@darden.virginia.edu", name: "Rabbits" })).json();
  // No repo yet: say so.
  assert.equal((await post("/audit/rabbitpick", { token })).status, 400);
  assert.equal((await (await post("/audit/rabbitload", { token })).json()).team.has_repo, false);
  assert.equal((await post("/audit/rabbitpick", { token: "bad" })).status, 401);
  const search = ["function searchParts(typed, catalog) {", "  const q = typed.trim().toUpperCase();", "  const out = [];", "  for (const p of catalog) if (matches(p, q)) out.push(p);", "  // newest first", "  out.sort((a, b) => b.added - a.added);", "  return out;", "  // done", "}", "", "function other() {}"].join("\n");
  await post("/audit/zip", { token, files: [{ path: "README.md", text: "# Parts" }, { path: "search.js", text: search }] });
  const r = await (await post("/audit/rabbitpick", { token })).json();
  assert.equal(r.pick.path, "search.js"); assert.equal(r.pick.start, 1); assert.equal(r.pick.end, 9);
  assert.equal(r.pick.code[0], "function searchParts(typed, catalog) {"); assert.equal(r.pick.code.length, 9);
  assert.deepEqual(r.pick.skip, { call: "matches", line: 4 });
  assert.equal(r.pick.reading, undefined, "the page doesn't get the answers before the check");
  assert.deepEqual(r.pick.call_site, { path: "search.js", line: 11, start: 1, code: search.split("\n") });
  assert.equal(r.picks.length, 1); assert.equal(r.left, 15);
  assert.match(JSON.stringify(fake.state.last.messages), /4\| {3}for \(const p of catalog\)/, "the AI sees numbered lines");
  // Reload by id.
  const l = await (await post("/audit/rabbitload", { token, id: r.pick.id })).json();
  assert.equal(l.pick.id, r.pick.id); assert.equal(l.team.has_repo, true);
  // Check: five verdicts, then the readings and the zoom-out.
  assert.equal((await post("/audit/rabbitcheck", { token, id: r.pick.id, answers: {} })).status, 400);
  const c = await (await post("/audit/rabbitcheck", { token, id: r.pick.id, answers: { "What it does": "finds parts", "Given": "typed text", "Then": "a list", "The steps": "a, b, c", "The skip": "checks a match" } })).json();
  assert.deepEqual(c.results.map(x => x.label), ["What it does", "Given", "Then", "The steps", "The skip"]);
  assert.equal(fake.state.last.model, "claude-haiku-5-5");
  assert.equal(c.zoom.mvc, "controller"); assert.equal(c.zoom.story, "Trent finds a part by number."); assert.equal(c.reading.steps.length, 3); assert.match(c.skip.expect, /matches/);
  const g = JSON.parse(wr("d1", "execute", "cwg", "--local", "--json", "--command", "SELECT puzzle, items FROM grades WHERE puzzle = 's13-rabbit-hole'"))[0].results;
  assert.deepEqual(g, [{ puzzle: "s13-rabbit-hole", items: 5 }]);
  // Another team can't open this pick.
  const other = await (await post("/audit/team", { code: "class123", me: "ccc3z@darden.virginia.edu", name: "Test R" })).json();
  assert.equal((await post("/audit/rabbitcheck", { token: other.token, id: r.pick.id, answers: { "Given": "x" } })).status, 404);
});

test("rabbit sign-in: class code first, then a name; finds the team (or the class team's); the key opens only the game", async () => {
  wr("d1", "execute", "cwg", "--local", "--command",
    "INSERT INTO roster (email, first, last, team) VALUES ('eee5v@darden.virginia.edu','Alan','Turing','Bunnies'),('fff6u@darden.virginia.edu','Kathleen','Booth','Bunnies'),('ggg7t@darden.virginia.edu','Lone','Wolf',NULL)");
  const made = await (await post("/audit/team", { code: "class123", me: "eee5v@darden.virginia.edu", name: "Bunnies" })).json();
  await post("/audit/zip", { token: made.token, files: [{ path: "search.js", text: Array.from({ length: 11 }, (_, i) => i === 3 ? "  for (const p of c) if (matches(p)) out.push(p);" : "// line " + (i + 1)).join("\n") }] });
  assert.equal((await post("/audit/rabbitsignin", { code: "nope", email: "eee5v@darden.virginia.edu" })).status, 401);
  assert.equal((await post("/audit/rabbitsignin", { code: "class123", email: "zzz@darden.virginia.edu" })).status, 404);
  assert.equal((await post("/audit/rabbitsignin", { code: "class123", email: "ggg7t@darden.virginia.edu" })).status, 404, "on no audit team and no class team");
  const a = await (await post("/audit/rabbitsignin", { code: "class123", email: "EEE5V@darden.virginia.edu" })).json();
  assert.equal(a.team.name, "Bunnies"); assert.ok(a.session);
  // Not on the audit team, but the same class team: found through classmates.
  const b = await (await post("/audit/rabbitsignin", { code: "class123", email: "fff6u@darden.virginia.edu" })).json();
  assert.equal(b.team.name, "Bunnies");
  const l = await (await post("/audit/rabbitload", { token: b.session })).json();
  assert.equal(l.team.name, "Bunnies"); assert.equal(l.team.has_repo, true);
  // The game key doesn't open the audit.
  assert.equal((await post("/audit/load", { token: b.session })).status, 401);
  assert.equal((await post("/audit/relink", { token: b.session })).status, 401);
  // An instructor on several teams chooses.
  wr("d1", "execute", "cwg", "--local", "--command", "UPDATE roster SET role = 'instructor' WHERE email = 'ccc3z@darden.virginia.edu'");
  const c = await (await post("/audit/rabbitsignin", { code: "class123", email: "ccc3z@darden.virginia.edu" })).json();
  assert.ok(c.choose.length >= 2);
  const d = await (await post("/audit/rabbitsignin", { code: "class123", email: "ccc3z@darden.virginia.edu", team_id: c.choose[1].id })).json();
  assert.equal(d.team.name, c.choose[1].name);
  // Participation: a student signed in by name who picks and checks shows up in the report, with times.
  const pk = await (await post("/audit/rabbitpick", { token: b.session })).json();
  await post("/audit/rabbitcheck", { token: b.session, id: pk.pick.id, answers: { "What it does": "x", "Given": "y" } });
  await post("/audit/rabbitcheck", { token: made.token, id: pk.pick.id, answers: { "What it does": "x" } }); // by audit link: no one to credit
  assert.equal((await post("/audit/rabbitreport", { code: "class123" })).status, 401);
  const rep = await (await post("/audit/rabbitreport", { code: "prof456" })).json();
  const kb = rep.students.find(x => x.email === "fff6u@darden.virginia.edu");
  assert.equal(kb.checks, 1); assert.equal(kb.picks, 1); assert.equal(kb.best, "5 of 5"); assert.equal(kb.class_team, "Bunnies"); assert.equal(kb.audit_team, "Bunnies");
  assert.ok(kb.first_check_at && kb.last_at);
  const at = rep.students.find(x => x.email === "eee5v@darden.virginia.edu");
  assert.equal(at.checks, 0); assert.equal(at.first_check_at, null);
  assert.ok(!rep.students.some(x => x.email === "ccc3z@darden.virginia.edu"), "instructors aren't listed");
});

test("rabbit: a class team with no audit team gets one from the game; repo asked only when missing; the audit page takes it over", async () => {
  wr("d1", "execute", "cwg", "--local", "--command",
    "INSERT INTO roster (email, first, last, team) VALUES ('hhh8s@darden.virginia.edu','Grace','Murray','Orion'),('iii9r@darden.virginia.edu','Katherine','Johnson','Orion'),('jjj0q@darden.virginia.edu','No','Team',NULL)");
  assert.equal((await post("/audit/rabbitsignin", { code: "class123", email: "jjj0q@darden.virginia.edu" })).status, 404, "no class team, no audit team");
  const a = await (await post("/audit/rabbitsignin", { code: "class123", email: "hhh8s@darden.virginia.edu" })).json();
  assert.equal(a.team.name, "Orion");
  const l = await (await post("/audit/rabbitload", { token: a.session })).json();
  assert.equal(l.team.has_repo, false);
  // A teammate finds the same team, not a second one.
  const b = await (await post("/audit/rabbitsignin", { code: "class123", email: "iii9r@darden.virginia.edu" })).json();
  assert.equal(b.team.name, "Orion");
  const n = JSON.parse(wr("d1", "execute", "cwg", "--local", "--json", "--command", "SELECT count(*) AS n FROM audit_teams WHERE name = 'Orion'"))[0].results[0].n;
  assert.equal(n, 1);
  assert.equal((await post("/audit/rabbitrepo", { token: a.session, repo_url: "not a link" })).status, 400);
  // Starting the audit later takes over the game's team instead of refusing.
  const t = await post("/audit/team", { code: "class123", me: "iii9r@darden.virginia.edu", name: "Orion Audit" });
  assert.equal(t.status, 200);
  const tj = await t.json();
  assert.ok(tj.token);
  const team = JSON.parse(wr("d1", "execute", "cwg", "--local", "--json", "--command", "SELECT name, created_by, members FROM audit_teams WHERE name = 'Orion Audit'"))[0].results[0];
  assert.equal(team.created_by, "iii9r@darden.virginia.edu");
  assert.deepEqual(JSON.parse(team.members).map(m => m.email).sort(), ["hhh8s@darden.virginia.edu", "iii9r@darden.virginia.edu"]);
  // The game's key still opens the same team.
  assert.equal((await (await post("/audit/rabbitload", { token: a.session })).json()).team.name, "Orion Audit");
  // Once a repo is on file, the game won't take another.
  await post("/audit/zip", { token: tj.token, files: [{ path: "a.js", text: "x" }] });
  assert.equal((await post("/audit/rabbitrepo", { token: a.session, repo_url: "https://github.com/x/y" })).status, 409);
});
