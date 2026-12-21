import test from "node:test";
import assert from "node:assert/strict";
import {addPlacementTargetsToMessage, canUsePlacementCard, chatTemplateItem, matchesActivatedPower, mergePlacementTargets} from "../scripts/chat-targets.mjs";

test("placement adds card targets without duplicates or losing existing targets", () => {
  const original = [{uuid: "old", name: "Old", result: "hit"}];
  assert.deepEqual(mergePlacementTargets(original, [{uuid: "old", name: "Updated"}, {uuid: "new", name: "New"}]),
    [{uuid: "old", name: "Updated", result: "hit"}, {uuid: "new", name: "New"}]);
  assert.equal(original[0].name, "Old");
});

test("roll cards resolve their weapon or gear from native, companion, and legacy metadata", () => {
  const previousGame = globalThis.game, previousFoundry = globalThis.foundry;
  const item = {uuid: "Actor.A.Item.W", documentName: "Item", type: "weapon"};
  const token = {actor: {items: new Map([["W", item]])}};
  globalThis.game = {scenes: new Map([["S", {tokens: new Map([["T", token]])}]]), actors: new Map()};
  globalThis.foundry = {utils: {fromUuidSync: uuid => uuid === item.uuid ? item : null}};
  try {
    const sources = [
      {"swade-better-templates": {rollItemUuid: item.uuid}},
      {"swade-better-combat": {attack: {itemUuid: item.uuid}}},
      {"swade-better-effects": {context: {itemUuid: item.uuid}}},
      {"swade-hud": {weaponOptions: {itemUuid: item.uuid}}},
      {"swade-tools": {itemroll: "W", usetoken: "T"}}
    ];
    for (const flags of sources) assert.equal(chatTemplateItem({flags: {swade: {item: "W"}, ...flags}, speaker: {scene: "S"}}), item);
    assert.equal(chatTemplateItem({significantRoll: {options: {"swade-better-effects": {itemUuid: item.uuid}}}}), item);
    assert.equal(chatTemplateItem({flags: {...sources[2], "swade-better-templates": {regionUuid: "Region.R"}}}), null);
  } finally { globalThis.game = previousGame; globalThis.foundry = previousFoundry; }
});

test("GM-issued placement offers authorize only the linked template and actor", () => {
  const owner = {id: "player"};
  const item = {uuid: "Item.blast"};
  const actor = {uuid: "Actor.caster", testUserPermission: user => user === owner};
  const card = {testUserPermission: () => false, author: {isGM: true}, whisper: [owner.id],
    flags: {"swade-better-effects": {applicationTemplate: {itemUuid: item.uuid, actorUuid: actor.uuid}}}};
  assert.equal(canUsePlacementCard(card, owner, item, actor), true);
  assert.equal(canUsePlacementCard(card, {}, item, actor), false);
  assert.equal(canUsePlacementCard(card, owner, {uuid: "Item.unrelated"}, actor), false);
  assert.equal(canUsePlacementCard({...card, author: {isGM: false}}, owner, item, actor), false);
});

test("placement persists targets and effect context only on an authorized source card", async () => {
  const previous = globalThis.game;
  let allowed = true;
  const updates = [];
  const message = {testUserPermission: () => allowed, getFlag: () => [{uuid: "existing", name: "Existing"}],
    flags: {"swade-better-effects": {context: {targetUuids: ["existing"]}}},
    update: async data => updates.push(data)};
  globalThis.game = {messages: new Map([["card", message]])};
  try {
    await addPlacementTargetsToMessage("card", [{uuid: "placed", name: "Placed"}], {});
    assert.deepEqual(updates[0]["flags.swade.targets"].map(target => target.uuid), ["existing", "placed"]);
    assert.deepEqual(updates[0]["flags.swade-better-effects.context.targetUuids"], ["existing", "placed"]);
    allowed = false;
    await addPlacementTargetsToMessage("card", [{uuid: "other"}], {});
    assert.equal(updates.length, 1);
  } finally { globalThis.game = previous; }
});

test("an area placement records coverage without changing existing targets when selection is off", async () => {
  const previous = globalThis.game;
  const updates = [];
  const message = {testUserPermission: () => true, getFlag: () => ["previous"], update: async data => updates.push(data)};
  globalThis.game = {messages: new Map([["card", message]])};
  try {
    await addPlacementTargetsToMessage("card", [], {}, undefined, undefined, {areaTokens: [{uuid: "previous"}, {uuid: "new"}]});
    assert.deepEqual(updates, [{"flags.swade-better-templates.areaEffectTargets": ["previous", "new"]}]);
  } finally { globalThis.game = previous; }
});

test("a gear power activation authorizes its caster and token without requiring an owned copy of the power", () => {
  const owner = {id: "owner"}, stranger = {id: "stranger"};
  const power = {uuid: "Item.world-power", type: "power"};
  const actor = {uuid: "Actor.caster", testUserPermission: user => user === owner};
  const token = {uuid: "Scene.scene.Token.caster"};
  const card = {author: {isGM: true}, whisper: [owner.id], flags: {"swade-better-combat": {activatedPower: {
    itemUuid: power.uuid, actorUuid: actor.uuid, tokenUuid: token.uuid
  }}}};
  assert.equal(matchesActivatedPower(card, owner, power, actor, token), true);
  assert.equal(matchesActivatedPower(card, stranger, power, actor, token), false);
  assert.equal(matchesActivatedPower(card, owner, power, {...actor, uuid: "Actor.donor"}, token), false);
  assert.equal(matchesActivatedPower(card, owner, power, actor, {uuid: "Scene.scene.Token.other"}), false);
});
