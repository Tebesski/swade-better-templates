import assert from "node:assert/strict";
import {test} from "node:test";
import {defaultBehavior, normalizeAutomation} from "../scripts/data.mjs";
import {oppositionForTargets, placementOpposition, postStandaloneOpposition} from "../scripts/opposition.mjs";

const caster = {uuid: "caster", disposition: 1, actor: {}};
const friendly = {uuid: "ally", name: "Ally", disposition: 1, actor: {}};
const hostile = {uuid: "enemy", name: "Enemy", disposition: -1, actor: {}};

test("placement uses the linked cast by default and fixed TNs for their matching targets", () => {
  const entry = defaultBehavior("opposedRoll");
  assert.equal(entry.system.tn, "@casting-trait");
  assert.equal(entry.system.trait, "");
  const behaviors = normalizeAutomation({behaviors: [
    {...entry, target: "enemies", system: {tn: 8, trait: " Athletics "}}, entry
  ]}).behaviors;
  assert.deepEqual(behaviors[0].triggers, ["onPlace"]);
  const requests = placementOpposition(behaviors, [friendly, hostile], caster, "cast");
  assert.deepEqual(requests, [
    {targetNumber: 8, targetUuids: ["enemy"], trait: "Athletics"}, {castMessageId: "cast", targetUuids: ["ally"]}
  ]);
  assert.deepEqual(oppositionForTargets(requests, ["ally"]), [requests[1]]);
  assert.deepEqual(placementOpposition(behaviors, [friendly, hostile], caster, null), [requests[0]]);
});

test("targets with no placement damage receive a standalone opposed roll card", async () => {
  const entry = {...defaultBehavior("opposedRoll"), system: {tn: "5", trait: "spirit"}};
  const damage = {...defaultBehavior("rollDamage"), triggers: ["onPlace"], target: "enemies"};
  const tokens = [friendly, hostile], behaviors = [entry, damage];
  const requests = placementOpposition(behaviors, tokens, caster);
  const messages = [];
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async data => messages.push(data)};
  await postStandaloneOpposition(requests, tokens, behaviors, {name: "Burst"}, caster.actor, caster);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].flags["swade-better-templates"].opposedRolls, [{targetNumber: 5, targetUuids: ["ally"], trait: "spirit"}]);
  assert.deepEqual(messages[0].flags.swade.targets, [{uuid: "ally", name: "Ally"}]);
});
