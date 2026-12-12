import test from "node:test";
import assert from "node:assert/strict";
import {handleDamageDialog, requestDamageDialog} from "../scripts/damage-dialog.mjs";

test("damage dialogs are queried on the active placing user rather than the GM", async () => {
  globalThis.game = {user: {id: "gm", isGM: true}};
  const data = {regionUuid: "Scene.qa.Region.area", targetUuids: ["target-a", "target-b"]};
  let calls = 0;
  const owner = {id: "player", active: true, query: async (name, payload, options) => {
    calls++;
    assert.equal(name, "swade-better-templates.damageDialog");
    assert.equal(payload, data);
    assert.equal(options.timeout, 120000);
    return {total: 12};
  }};
  assert.deepEqual(await requestDamageDialog(data, owner), {total: 12});
  assert.equal(calls, 1);
});

test("only GM requests can open a template damage dialog", async () => {
  await assert.rejects(handleDamageDialog({}, {user: {isGM: false}}), /Only a GM/i);
});

test("the GM saves a player's inline template damage on the original placement card", async () => {
  const card = {id: "offer"}, target = {uuid: "victim", parent: {id: "scene"}};
  const rolled = {total: 9, _evaluated: true};
  const saved = [];
  globalThis.fromUuid = async uuid => ({region: {parent: {id: "scene"}}, victim: target})[uuid];
  globalThis.Roll = {fromData: data => { assert.equal(data.total, 9); return rolled; }};
  globalThis.game = {user: {id: "gm", isGM: true}, messages: new Map([[card.id, card]]),
    modules: new Map([["swade-better-effects", {api: {saveTemplateDamage: async (...args) => saved.push(args)}}]])};
  const data = {regionUuid: "region", targetUuids: ["victim"], inlineMessageId: card.id, inlineLabel: "Blast"};
  const owner = {id: "player", active: true, query: async () => ({total: 9, roll: {total: 9}})};
  assert.equal((await requestDamageDialog(data, owner)).total, 9);
  assert.deepEqual(saved, [[card, rolled, [target], "Blast"]]);
});

test("recipient rolls captured damage once with targets and flags and cleans up on cancel", async () => {
  const actor = {uuid: "actor"}, token = {uuid: "caster"};
  const target = {uuid: "victim", id: "victim", parent: {id: "scene"}};
  const region = {parent: {id: "scene"}, getFlag: () => ({ownerId: "player"})};
  const docs = {actor, caster: token, victim: target, region};
  globalThis.fromUuid = async uuid => docs[uuid];
  const roll = {options: {}, terms: [{options: {}}], ap: 3, isHeavyWeapon: true};
  globalThis.Roll = {fromData: source => { assert.deepEqual(source, {formula: "2d6x"}); return roll; }};
  let hook, removed = 0, dialogs = 0, cancel = false;
  globalThis.Hooks = {on: (_name, fn) => { hook = fn; return 42; }, off: (_name, id) => { assert.equal(id, 42); removed++; }};
  globalThis.foundry = {utils: {randomID: () => "marker", mergeObject: (a, b) => ({...a, ...b})}};
  globalThis.ChatMessage = {getSpeaker: context => context};
  globalThis.canvas = {ready: true, scene: {id: "scene"}, tokens: {setTargets: ids => assert.deepEqual(ids, ["victim"])}};
  const data = {regionUuid: "region", actorUuid: "actor", tokenUuid: "caster", targetUuids: ["victim"],
    roll: {formula: "2d6x"}, flags: {swade: {targets: [{uuid: "victim"}]},
      "swade-better-templates": {opposedRolls: [{castMessageId: "cast", targetUuids: ["victim"]}]}},
    title: "Damage", flavor: "Field"};
  globalThis.game = {user: {id: "player", isGM: false}, modules: new Map(), swade: {RollDialog: {asPromise: async ctx => {
    dialogs++;
    assert.equal(ctx.actor, actor);
    assert.equal(ctx.roll, roll);
    assert.equal(ctx.ap, 3);
    assert.equal(ctx.isHeavyWeapon, true);
    if (cancel) return null;
    hook({rolls: [{options: {}, terms: roll.terms}], toObject: () => ({flags: {}}),
      updateSource: source => assert.deepEqual(source.flags, data.flags)});
    return {total: 9};
  }}}};
  assert.deepEqual(await handleDamageDialog(data, {user: {isGM: true}}), {total: 9});
  cancel = true;
  assert.equal(await handleDamageDialog(data, {user: {isGM: true}}), null);
  assert.equal(dialogs, 2);
  assert.equal(removed, 2);
  game.user.id = "unrelated-player";
  assert.equal(await handleDamageDialog(data, {user: {isGM: true}}), null);
  assert.equal(dialogs, 2);
});

test("inline damage restores deferred rules on the recipient's reconstructed roll", async () => {
  const effectsId = "swade-better-effects";
  const region = {parent: {id: "scene"}, getFlag: () => ({ownerId: "player"})};
  const actor = {uuid: "actor"};
  globalThis.fromUuid = async uuid => ({region, actor})[uuid];
  globalThis.canvas = {ready: false};
  const roll = {options: {[effectsId]: {roll: ["fire"]}}, terms: [{options: {}}]};
  globalThis.Roll = {fromData: () => roll};
  const registered = new WeakSet();
  const api = {tagRoll: (prepared, flags, options) => {
    assert.equal(prepared, roll);
    assert.deepEqual(flags, ["fire"]);
    assert.equal(options.deferDamage, true);
    assert.equal(options.inlineDamage, true);
    registered.add(prepared.terms[0]);
  }};
  globalThis.game = {user: {id: "player", isGM: false}, modules: new Map([[effectsId, {active: true, api}]]),
    swade: {RollDialog: {asPromise: async context => {
      assert.ok(registered.has(context.roll.terms[0]));
      return {total: 7, toJSON: () => ({total: 7})};
    }}}};
  const result = await handleDamageDialog({regionUuid: "region", actorUuid: "actor", targetUuids: [],
    inlineMessageId: "source-card"}, {user: {isGM: true}});
  assert.deepEqual(result, {total: 7, roll: {total: 7}});
});
