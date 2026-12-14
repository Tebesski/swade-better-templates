import {MODULE_ID, BEHAVIOR_TYPE} from "./data.mjs";
import {distanceInInches, tokenCenter} from "./geometry.mjs";
import {targetMatches} from "./targets.mjs";

export const COVER_LEVELS = Object.freeze({light: {label: "Light", penalty: -2}, medium: {label: "Medium", penalty: -4},
  heavy: {label: "Heavy", penalty: -6}, "near-total": {label: "Near Total", penalty: -8}});

// Ordinary zones protect occupants from attacks across the boundary. Always-on
// zones protect either side of the attack until the tokens are close enough.
export function coverAgainst(attackerZones, targetZones, distance = Infinity) {
  const shared = new Set(attackerZones.map(zone => zone.regionUuid));
  let best = null;
  let penalty = 0;
  const candidates = [...targetZones.filter(zone => zone.alwaysProvidesCover || !shared.has(zone.regionUuid)),
    ...attackerZones.filter(zone => zone.alwaysProvidesCover)];
  for (const zone of candidates) {
    if (zone.alwaysProvidesCover && Number.isFinite(zone.breakCoverWithin) && distance <= zone.breakCoverWithin + 1e-9) continue;
    const value = COVER_LEVELS[zone.level]?.penalty;
    if (value < penalty) {
      best = zone;
      penalty = value;
    }
  }
  return best;
}

const resolving = new Set();
export function tokenCoverZones(token, actor) {
  token = token?.document ?? token;
  if (!token?.regions?.size || resolving.has(token.uuid)) return [];
  resolving.add(token.uuid);
  try {
    // The flag hook already has the actor being prepared. Reading token.actor
    // here could materialize the same unlinked token's ActorDelta again.
    actor ??= token.actor;
    if (!actor) return [];
    const zones = [];
    for (const region of token.regions ?? []) {
      const behavior = region.behaviors.find(entry => entry.type === BEHAVIOR_TYPE && entry.active);
      if (!behavior?.system.automation?.enabled) continue;
      const placer = behavior.system.placerTokenUuid ? foundry.utils.fromUuidSync(behavior.system.placerTokenUuid) : null;
      for (const entry of behavior.system.automation.behaviors) {
        if (!entry.enabled || entry.type !== "addCover" || !COVER_LEVELS[entry.system.level]) continue;
        if (!targetMatches(entry, token, placer, actor)) continue;
        const {level, alwaysProvidesCover, breakCoverWithin} = entry.system;
        const zone = {regionUuid: region.uuid, level};
        if (alwaysProvidesCover) Object.assign(zone, {alwaysProvidesCover, breakCoverWithin});
        zones.push(zone);
      }
    }
    return zones;
  } finally { resolving.delete(token.uuid); }
}

function sourceToken(actor, supplied) {
  return supplied?.document ?? supplied ?? actor?.token ?? actor?.getActiveTokens?.(false, true)?.find(token => token.object?.controlled)
    ?? actor?.getActiveTokens?.(false, true)?.[0];
}
function contextCover(context, target) {
  const attacker = context.tokenUuid ? foundry.utils.fromUuidSync(context.tokenUuid) : null;
  target = target?.document ?? target;
  if (!attacker || !target || attacker === target || attacker.parent?.id !== target.parent?.id) return null;
  const attackerZones = tokenCoverZones(attacker), targetZones = tokenCoverZones(target);
  const hasCutoff = zone => zone.alwaysProvidesCover && Number.isFinite(zone.breakCoverWithin);
  const distance = attackerZones.some(hasCutoff) || targetZones.some(hasCutoff)
    ? distanceInInches(tokenCenter(attacker), tokenCenter(target), target.parent.grid, {roundDown: false}) : Infinity;
  return coverAgainst(attackerZones, targetZones, distance);
}
function isAttack(context) {
  const flags = context.roll ?? [];
  return context.rollType === "trait" && !flags.some(flag => ["support", "test", "opposed"].includes(flag))
    && flags.some(flag => ["attack", "weapon", "power", "shooting", "fighting", "throwing"].includes(flag));
}

export function registerCoverHooks() {
  Hooks.on("swadeBetterEffectsDocumentFlags", (doc, supplied, flags) => {
    const token = doc?.documentName === "Token" ? doc : doc?.documentName === "Actor" ? sourceToken(doc, supplied) : null;
    if (!token || resolving.has(token.uuid)) return;
    flags.push(...tokenCoverZones(token, doc.documentName === "Actor" ? doc : undefined).map(zone => `${zone.level}-cover`));
  });
  Hooks.on("swadeBetterEffectsRollContext", context => {
    if (!isAttack(context)) return;
    for (const uuid of context.targetUuids ?? []) {
      const cover = contextCover(context, foundry.utils.fromUuidSync(uuid));
      if (!cover) continue;
      const flag = `${cover.level}-cover-penalty`;
      if (!context.attacker.includes(flag)) context.attacker.push(flag);
      if (!context.roll.includes(flag)) context.roll.push(flag);
    }
  });
  Hooks.on("swadeBetterEffectsTraitAdjustment", (context, token, result) => {
    if (!isAttack(context)) return;
    const cover = contextCover(context, token);
    if (!cover) return;
    const {label, penalty} = COVER_LEVELS[cover.level];
    result.applied.push({label: `${label} Cover`, value: penalty, flags: [`${cover.level}-cover-penalty`]});
    result.value += penalty;
  });
  // The same native modifier is available when Better Effects is disabled.
  Hooks.on("swadePreRollSkill", (actor, skill, _roll, modifiers, options = {}) => {
    if (game.modules.get("swade-better-effects")?.active) return;
    const item = options.item;
    const context = {rollType: "trait", roll: [skill.system?.swid ?? skill.name?.toLowerCase(), item?.type],
      tokenUuid: sourceToken(actor)?.uuid};
    if (!isAttack(context)) return;
    const cover = contextCover(context, game.user.targets.first()?.document);
    if (cover) modifiers.push({label: `${COVER_LEVELS[cover.level].label} Cover`, value: COVER_LEVELS[cover.level].penalty});
  });
  CONFIG.queries[`${MODULE_ID}.placementTargets`] = ({sceneId, tokenIds}, {user}) => {
    if (!user?.isGM || canvas.scene?.id !== sceneId) return;
    canvas.tokens.setTargets(tokenIds.filter(id => canvas.scene.tokens.has(id)));
  };
}

export function placementTokens(region) {
  // Region membership is updated asynchronously after creation. Test geometry
  // directly so an instant template does not capture an empty membership cache.
  return region.parent.tokens.filter(token => token.testInsideRegion(region));
}

export async function selectPlacementTokens(region, user, tokenIds = placementTokens(region).map(token => token.id)) {
  if (user.id === game.user.id) {
    if (canvas.scene?.id === region.parent.id) canvas.tokens.setTargets(tokenIds);
  } else if (user.active) {
    try {
      await user.query(`${MODULE_ID}.placementTargets`, {sceneId: region.parent.id, tokenIds}, {timeout: 5000});
    } catch (error) {
      // A disconnected client cannot select targets, but the region can still resolve.
      console.warn(`${MODULE_ID} | Could not select placement targets`, error);
    }
  }
}
