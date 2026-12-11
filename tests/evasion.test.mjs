import assert from "node:assert/strict";
import test from "node:test";
import {defaultAutomation, defaultBehavior, normalizeAutomation} from "../scripts/data.mjs";
import {addImprovedDodge, evasionTargets} from "../scripts/evasion.mjs";
import {eligiblePlacementTargets} from "../scripts/targets.mjs";
import {resolveCastOptions} from "../scripts/variants.mjs";

test("template Evasion adds Improved Dodge once and respects its stable ID", () => {
  const modifiers = [{label: "Evasion", value: -2}];
  addImprovedDodge({itemTypes: {edge: [{name: "Dodge", system: {swid: "dodge"}}]}}, modifiers);
  assert.equal(modifiers.length, 1);
  const actor = {itemTypes: {edge: [{name: "Localized Edge", system: {swid: "improved-dodge"}}]}};
  addImprovedDodge(actor, modifiers);
  addImprovedDodge(actor, modifiers);
  assert.deepEqual(modifiers[1], {label: "Localized Edge", value: 2});
  assert.equal(modifiers.length, 2);
});

test("normal, raised, and modified casts keep Evasion placement-only", () => {
  const evasion = defaultBehavior("evasion");
  assert.deepEqual(evasion.system, {trait: "agility", modifier: -2, flags: "", note: ""});
  evasion.triggers = ["tokenEnter"];
  const raiseEvasion = {...defaultBehavior("evasion"), replaces: evasion.id};
  raiseEvasion.system.modifier = -4;
  const change = defaultBehavior("modifyEvasion");
  Object.assign(change.system, {trait: "Athletics", modifier: 2, flags: "burst", note: "Dive behind a wall."});
  evasion.type = "evade";
  raiseEvasion.type = "evade";
  change.type = "modifyEvade";
  const automation = normalizeAutomation({...defaultAutomation(), shapes: ["small"], behaviors: [evasion],
    raises: [{level: 1, mode: "extend", changes: [raiseEvasion]}],
    modifiers: [{id: "dive", name: "Dive", options: [{id: "base", cost: 1, changes: [change]}]}]});
  const normal = resolveCastOptions(automation, {baseShape: "small"}).automation.behaviors[0];
  assert.equal(normal.type, "evasion");
  assert.deepEqual(normal.triggers, ["onPlace"]);
  assert.equal(normal.system.modifier, -2);
  const raised = resolveCastOptions(automation, {baseShape: "small", raise: 1, modifiers: ["dive"]}).automation.behaviors;
  assert.equal(raised.length, 1);
  assert.deepEqual(raised[0].system, {trait: "Athletics", modifier: "(-4) + (2)", flags: "burst", note: "Dive behind a wall."});
});

test("placement selects the union of eligible template targets and Evasion deduplicates linked actors", () => {
  const prevGame = globalThis.game, prevConst = globalThis.CONST;
  globalThis.game = {modules: new Map()};
  globalThis.CONST = {TOKEN_DISPOSITIONS: {HOSTILE: -1}};
  try {
    const token = (id, disposition, flags = []) => ({id, uuid: `Token.${id}`, disposition,
      actor: {uuid: `Actor.${id}`, type: "character", getFlag: () => flags}});
    const placer = token("caster", 1);
    const hostile = token("hostile", -1);
    const linked = {...token("linked", -1), actor: hostile.actor};
    const immune = token("immune", -1, ["immune"]);
    const neutral = token("neutral", 0);
    const vehicle = token("vehicle", -1);
    vehicle.actor.type = "vehicle";
    const tokens = [placer, hostile, linked, immune, neutral, vehicle];
    const evasion = {...defaultBehavior("evasion"), target: "hostiles", excludedFlags: "immune"};
    const duplicate = {...defaultBehavior("evasion"), target: "hostiles", excludedFlags: "immune"};
    const aid = {...defaultBehavior("addEffect"), target: "placer"};
    const terrain = defaultBehavior("difficultTerrain");
    assert.deepEqual(eligiblePlacementTargets(tokens, [evasion, terrain], placer), [hostile, linked]);
    assert.deepEqual(eligiblePlacementTargets(tokens, [evasion, terrain, aid], placer), [placer, hostile, linked]);
    assert.deepEqual(eligiblePlacementTargets(tokens, [terrain], placer), tokens);
    assert.deepEqual(evasionTargets(tokens, [evasion, duplicate], placer), [{token: hostile, entry: evasion}]);
  } finally {
    globalThis.game = prevGame;
    globalThis.CONST = prevConst;
  }
});
