import test from "node:test";
import assert from "node:assert/strict";
import {coverAgainst, COVER_LEVELS, placementTokens, selectPlacementTokens, tokenCoverZones} from "../scripts/cover.mjs";
import {BEHAVIOR_TYPE, defaultAutomation, defaultBehavior, exportAutomation, importAutomation} from "../scripts/data.mjs";

test("instant placement targets geometry even before membership is cached and after deletion", async () => {
  const inside = {id: "inside", testInsideRegion: () => true};
  const outside = {id: "outside", testInsideRegion: () => false};
  const region = {parent: {id: "scene", tokens: [inside, outside]}, tokens: new Set()};
  assert.deepEqual(placementTokens(region), [inside]);
  const previousGame = globalThis.game, previousCanvas = globalThis.canvas;
  const selected = [];
  globalThis.game = {user: {id: "gm"}};
  globalThis.canvas = {scene: {id: "scene"}, tokens: {setTargets: ids => selected.push(ids)}};
  try {
    await selectPlacementTokens(region, game.user);
    const ids = placementTokens(region).map(token => token.id);
    region.parent.tokens = [];
    await selectPlacementTokens(region, game.user, ids);
    assert.deepEqual(selected, [["inside"], ["inside"]]);
  } finally { globalThis.game = previousGame; globalThis.canvas = previousCanvas; }
});

test("cover applies only across zone boundaries and overlaps use the strongest cover", () => {
  const light = {regionUuid: "Scene.A.Region.light", level: "light"};
  const heavy = {regionUuid: "Scene.A.Region.heavy", level: "heavy"};
  for (const [level, penalty] of Object.entries({light: -2, medium: -4, heavy: -6, "near-total": -8})) {
    const zone = {...light, level};
    assert.equal(COVER_LEVELS[coverAgainst([], [zone]).level].penalty, penalty);
    assert.equal(coverAgainst([zone], [zone]), null);
  }
  assert.equal(coverAgainst([], [light, heavy]), heavy);
  assert.equal(coverAgainst([heavy], [light, heavy]), light);
  assert.equal(coverAgainst([light], [heavy]), heavy);
  assert.equal(coverAgainst([heavy], []), null);
});

test("cover levels and opt-out placement targeting survive export and legacy defaults", () => {
  assert.equal(defaultAutomation().selectTokensOnPlacement, true);
  const behavior = defaultBehavior("addCover");
  assert.deepEqual(behavior.triggers, ["whileWithin"]);
  assert.equal(behavior.system.alwaysProvidesCover, false);
  assert.equal(behavior.system.breakCoverWithin, "");
  behavior.system.level = "near-total";
  behavior.system.alwaysProvidesCover = true;
  behavior.system.breakCoverWithin = 2;
  const restored = importAutomation(exportAutomation({...defaultAutomation(), selectTokensOnPlacement: false, behaviors: [behavior]}));
  assert.equal(restored.selectTokensOnPlacement, false);
  assert.deepEqual(restored.behaviors[0].system, {level: "near-total", alwaysProvidesCover: true, breakCoverWithin: 2});
});

test("always-on cover applies in both directions, with a per-zone inclusive distance cutoff", () => {
  const unlimited = {regionUuid: "mist", level: "light", alwaysProvidesCover: true, breakCoverWithin: ""};
  const limited = {regionUuid: "smoke", level: "heavy", alwaysProvidesCover: true, breakCoverWithin: 2};
  const ordinary = {regionUuid: "wall", level: "medium"};
  for (const [from, to] of [[[limited], [limited]], [[limited], []], [[], [limited]]]) {
    assert.equal(coverAgainst(from, to, 2), null);
    assert.equal(coverAgainst(from, to, 2.1), limited);
  }
  assert.equal(coverAgainst([unlimited], [], 0), unlimited);
  assert.equal(coverAgainst([limited, unlimited], [], 1), unlimited);
  assert.equal(coverAgainst([limited], [ordinary], 1), ordinary);
  assert.equal(coverAgainst([limited], [ordinary], 3), limited);
});

test("cover lookup during actor preparation uses the available actor without materializing the token", () => {
  const previous = globalThis.game;
  const actor = {uuid: "Scene.A.Token.T.Actor.A", getFlag: () => ["defensive"]};
  const token = {uuid: "Scene.A.Token.T", regions: new Set(), get actor() {
    throw new Error("Token actor is still being constructed");
  }};
  globalThis.game = {modules: new Map()};
  try {
    assert.deepEqual(tokenCoverZones(token), []);
    const behavior = defaultBehavior("addCover");
    Object.assign(behavior, {enabled: true, requiredFlags: "defensive"});
    token.regions.add({uuid: "Scene.A.Region.cover", behaviors: [{
      type: BEHAVIOR_TYPE, active: true, system: {automation: {enabled: true, behaviors: [behavior]}}
    }]});
    assert.deepEqual(tokenCoverZones(token, actor), [{regionUuid: "Scene.A.Region.cover", level: behavior.system.level}]);
  } finally { globalThis.game = previous; }
});
