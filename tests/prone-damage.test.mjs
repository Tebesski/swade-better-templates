import assert from "node:assert/strict";
import test from "node:test";
import {AREA_EFFECT_FLAG, proneAreaDamageRule} from "../scripts/prone-damage.mjs";

test("Prone reduces Area Effect damage per defender from 3 inches away", () => {
  const scene = {grid: {size: 100, distance: 1}};
  const token = (x, parent = scene) => ({parent, getCenterPoint: () => ({x, y: 0})});
  const source = token(0);
  const prone = {statuses: new Set(["prone"])};
  const standing = {statuses: new Set()};
  const area = {roll: [AREA_EFFECT_FLAG]};
  const rule = proneAreaDamageRule(area, prone, token(300), source);
  assert.deepEqual(rule, {selector: "incoming-damage", type: "subtract", value: 4, resolutionOnly: true, label: "Prone (Area Effect)"});
  assert.deepEqual(proneAreaDamageRule({roll: []}, prone, token(320), source, true), rule);
  assert.equal(proneAreaDamageRule(area, prone, token(299), source), null);
  assert.equal(proneAreaDamageRule(area, standing, token(300), source), null);
  assert.equal(proneAreaDamageRule({roll: ["attack", "ranged"]}, prone, token(300), source), null);
  assert.equal(proneAreaDamageRule(area, prone, token(300, {...scene}), source), null);
});
