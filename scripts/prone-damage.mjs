import {MODULE_ID} from "./data.mjs";
import {distanceInInches, tokenCenter} from "./geometry.mjs";
import {t} from "./i18n.mjs";

export const AREA_EFFECT_FLAG = "area-effect";
const areaFlags = new Set([AREA_EFFECT_FLAG, "area-effect-attack", "aoe"]);

export function proneAreaDamageRule(context, actor, token, source, recordedArea = false) {
  const area = recordedArea || context.roll?.some(flag => areaFlags.has(flag)) || context.item?.some(flag => areaFlags.has(flag));
  if (!area || !actor?.statuses?.has("prone") || !source || !token || !source.parent || source.parent !== token.parent) return null;
  if (!(distanceInInches(tokenCenter(source), tokenCenter(token), token.parent.grid) >= 3)) return null;
  return {selector: "incoming-damage", type: "subtract", value: 4, resolutionOnly: true,
    label: t("swade-better-templates.ProneAreaDamage")};
}

export function registerProneDamage() {
  Hooks.on("swadeBetterEffectsDamageRules", (context, actor, defender, _item, rules) => {
    const token = defender?.document ?? defender;
    if (!actor?.statuses?.has("prone") || !token) return;
    const card = context.betterCombatAttackId && game.messages.get(context.betterCombatAttackId);
    const recordedArea = card?.getFlag(MODULE_ID, "areaEffectTargets")?.includes(token.uuid);
    const uuid = context.tokenUuid;
    const source = uuid ? foundry.utils.fromUuidSync(uuid) : null;
    const rule = proneAreaDamageRule(context, actor, token, source, recordedArea);
    if (rule) rules.push(rule);
  });
}
