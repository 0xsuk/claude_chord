import { test } from "node:test";
import assert from "node:assert/strict";
import { setLangResolver } from "../src/core/i18n.ts";
import { beatAt, formatTake, groupOnsets, noteSpans, pedalChanges, sanitizeEvents, type Take } from "../src/core/take.ts";

const take: Take = {
  id: "20261208-000000",
  startedAt: "2026-12-08T00:00:00.000Z",
  length: 4000,
  bpm: 120,
  clicks: [100, 600, 1100, 1600, 2100, 2600, 3100, 3600],
  devices: ["TEST"],
  events: [
    { t: 1112, type: "on", note: 60, vel: 80 },
    { t: 1120, type: "on", note: 64, vel: 70 },
    { t: 1130, type: "on", note: 67, vel: 60 },
    { t: 1200, type: "pedal", value: 127 },
    { t: 1210, type: "pedal", value: 100 },
    { t: 1590, type: "off", note: 60 },
    { t: 1595, type: "off", note: 64 },
    { t: 1600, type: "off", note: 67 },
    { t: 1580, type: "pedal", value: 0 },
    { t: 2350, type: "on", note: 72, vel: 90 },
  ],
};

test("beatAt: first click is 1, follows the clicks when the tempo changes", () => {
  assert.equal(beatAt(take.clicks, 120, 100)!.beat, 1);
  assert.equal(beatAt(take.clicks, 120, 350)!.beat, 1.5);
  assert.equal(beatAt([0, 500, 1500], 120, 1000)!.beat, 2.5);
  assert.equal(beatAt([0, 500], 120, 1000)!.beat, 3);
  assert.equal(beatAt([], 120, 1000), null);
});

test("note spans, chord grouping and pedal changes", () => {
  const spans = noteSpans(take.events);
  assert.equal(spans.length, 4);
  assert.equal(spans[3].off, null);
  const g = groupOnsets(spans);
  assert.deepEqual(g.map((x) => x.length), [3, 1]);
  assert.deepEqual(pedalChanges(take.events), [{ t: 1200, down: true }, { t: 1580, down: false }]);
});

test("formatTake shows beat, offset, chord name and pedal", () => {
  const s = formatTake(take);
  assert.match(s, /BPM 120/);
  assert.match(s, /3\.02 +\+12ms +chord C4 E4 G4 \(C\)/);
  assert.match(s, /per note \+0\/\+8\/\+18ms/);
  assert.match(s, /pedal down/);
  assert.match(s, /5\.50 +\+0ms +note C5/);
  assert.match(s, /len 3\.30\+/);
});

test("formatTake in Japanese", () => {
  setLangResolver(() => "ja");
  try {
    const s = formatTake(take);
    assert.match(s, /3\.02 +\+12ms +和音 C4 E4 G4（C）/);
    assert.match(s, /ペダル 踏む/);
  } finally {
    setLangResolver(() => "en");
  }
});

test("without a metronome, times are still shown", () => {
  const s = formatTake({ ...take, bpm: null, clicks: [] });
  assert.match(s, /Metronome: off/);
  assert.match(s, /1\.112s +- +- +chord/);
});

test("sanitizeEvents drops bad values", () => {
  const e = sanitizeEvents([{ t: 1, type: "on", note: 60, vel: 80 }, { t: 2, type: "on", note: 200, vel: 1 }, { t: "x", type: "off", note: 60 }, { t: 3, type: "rm -rf" }], 1000);
  assert.equal(e.length, 1);
});
