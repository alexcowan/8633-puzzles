// Unit tests for the Auditor's Rubric parsing (no worker needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { submission } from "../worker/src/audit.js";

test("audit: reads the Submission rows of the Rubric, skipping placeholders", () => {
  const csv = [
    ",Vibe Code Audit: Parts Pals,,,,",
    ",Submission,,,,",
    ',Team members,"Findley Bowie, Julia Boyer",,,',
    ",Product charter and design notes,https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz123/edit,,,",
    ",Repo,[GitHub link],,,",
    ",Deployed app (optional),https://parts.example.com,,,",
    ",A1. The experiment,,,https://github.com/x/y/blob/main/docs/a.md,",
  ].join("\n");
  assert.deepEqual(submission(csv), { notes: "https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz123/edit", deployed: "https://parts.example.com" });
  assert.equal(submission(csv.replace("[GitHub link]", "https://github.com/team/app")).repo, "https://github.com/team/app");
});

import { extract, unstring, normalizePick } from "../worker/src/rabbit.js";
test("rabbit extract: exact lines, within what the slice holds, a sensible length", () => {
  const slice = { files: [{ path: "a.js", text: ["l1", "l2", "l3", "l4", "l5", "l6", "… [cut: file continues]"].join("\n") }] };
  assert.deepEqual(extract(slice, { path: "a.js", start_line: 2, end_line: 5 }).code, ["l2", "l3", "l4", "l5"]);
  assert.match(extract(slice, { path: "a.js", start_line: 2, end_line: 7 }).error, /aren't all in/);
  assert.match(extract(slice, { path: "a.js", start_line: 1, end_line: 2 }).error, /pick something/);
  assert.match(extract(slice, { path: "b.js", start_line: 1, end_line: 4 }).error, /isn't one of the files/);
});

test("rabbit unstring: objects, JSON strings, and leaked tool-call markup", () => {
  assert.deepEqual(unstring({ a: 1 }), { a: 1 });
  assert.deepEqual(unstring('{"a":1}'), { a: 1 });
  assert.deepEqual(unstring(' <parameter name="does">Hides the cards that don\'t match.</parameter>\n<parameter name="steps">["Read the pick", "Hide the rest"]</parameter>'),
    { does: "Hides the cards that don't match.", steps: ["Read the pick", "Hide the rest"] });
  assert.equal(unstring("plain text"), "plain text");
});

test("rabbit normalizePick: collects fields the AI left at the top level; null if still incomplete", () => {
  const early = { path: "a.js", start_line: 1, end_line: 9, name: "f",
    reading: { does: "Finds outfits." }, given: "Occasion and weather", then: "Up to three outfits", steps: "1. Filter\n2. Score\n3. Return",
    zoom: '{"story":"Style me"}', mvc: "controller", mvc_note: "n", called_by: "c", depends_on: "d", idea: "readability", idea_note: "i", one_level_down: "o",
    skip: { call: "underused", line: 35 }, expect: "e", safe_because: "s" };
  const p = normalizePick(early);
  assert.equal(p.reading.given, "Occasion and weather"); assert.deepEqual(p.reading.steps, ["Filter", "Score", "Return"]);
  assert.equal(p.zoom.story, "Style me"); assert.equal(p.zoom.mvc, "controller"); assert.equal(p.skip.expect, "e");
  assert.equal(normalizePick({ reading: { does: "x" }, zoom: { story: "y" } }), null);
});
