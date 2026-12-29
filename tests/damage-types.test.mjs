import assert from "node:assert/strict";
import test from "node:test";
import {editDamageFlags, templateDamageFlags} from "../scripts/damage-types.mjs";
import {normalizeAutomation} from "../scripts/data.mjs";

const api = {inferredDamageFlags: flags => flags.filter(flag => ["fire", "cold"].includes(flag)).map(flag => "damage-" + flag)};

test("removing a template's inferred type survives saving, and keeps unrelated flags", () => {
  const system = {flags: "fire, magic, damage-sonic"};
  assert.deepEqual(templateDamageFlags(system, api), ["fire", "magic", "damage-sonic", "damage-fire"]);
  editDamageFlags(system, "fire, magic, damage-sonic", api);
  const {behaviors: [saved]} = normalizeAutomation({behaviors: [{type: "rollDamage", system}]});
  assert.deepEqual(templateDamageFlags(saved.system, api), ["fire", "magic", "damage-sonic"]);
  editDamageFlags(saved.system, "cold, magic, damage-sonic", api);
  assert.deepEqual(templateDamageFlags(saved.system, api), ["cold", "magic", "damage-sonic", "damage-cold"]);
});

test("an inferred type follows a changed flag, while an explicitly chosen type stays", () => {
  const system = {flags: "fire, damage-sonic"};
  editDamageFlags(system, "cold, damage-sonic, damage-fire", api);
  assert.deepEqual(templateDamageFlags(system, api), ["cold", "damage-sonic", "damage-cold"]);
  assert.deepEqual(templateDamageFlags(system, api, ["damage-cold"]), ["cold", "damage-sonic"]);
});

test("deleting an explicit type also suppresses its matching inference", () => {
  const system = {flags: "fire, damage-fire"};
  editDamageFlags(system, "fire", api);
  assert.deepEqual(templateDamageFlags(system, api), ["fire"]);
});
