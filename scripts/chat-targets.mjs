import {MODULE_ID, EFFECTS_ID, SUPPORTED_TYPES} from "./data.mjs";

const pending = new Map();
const ITEM_MARKER = "sbtRollItemUuid";
const effectRollContext = message => message.flags?.[EFFECTS_ID]?.context ?? message.significantRoll?.options?.[EFFECTS_ID];

export function registerRollTemplateSource() {
  const mark = (item, roll) => {
    if (!item?.uuid || item.type === "power" || !SUPPORTED_TYPES.has(item.type) || !roll?.terms?.[0]) return;
    // The native dialog rebuilds the Roll from its original terms.
    (roll.terms[0].options ??= {})[ITEM_MARKER] = item.uuid;
  };
  const markTrait = (_actor, _trait, roll, _modifiers, options) => {
    if (!options?.sbsResistance) mark(options?.item, roll);
  };
  Hooks.on("swadePreRollSkill", markTrait);
  Hooks.on("swadePreRollAttribute", markTrait);
  Hooks.on("swadeRollDamage", (_actor, item, roll) => mark(item, roll));
  Hooks.on("preCreateChatMessage", (message, _data, _options, userId) => {
    if (userId !== game.user.id) return;
    const uuid = message.rolls.find(roll => roll.terms[0]?.options?.[ITEM_MARKER])?.terms[0].options[ITEM_MARKER];
    if (uuid) message.updateSource({[`flags.${MODULE_ID}.rollItemUuid`]: uuid});
  });
}

export function chatTemplateItem(message, {cardItemUuid, castItemUuid} = {}) {
  const flags = message.flags;
  const effects = effectRollContext(message);
  // Damage and resistance generated while resolving a region should not offer
  // another placement of that same template.
  if (flags?.[MODULE_ID]?.regionUuid || effects?.opposition || effects?.response || effects?.request) return null;
  const combat = flags?.["swade-better-combat"];
  const hud = flags?.["swade-hud"];
  const uuids = [flags?.swade?.item, flags?.swade?.itemUuid, message.type === "itemCard" ? message.system?.uuid : null,
    castItemUuid, hud?.powerCast?.itemUuid, flags?.[MODULE_ID]?.rollItemUuid, combat?.attack?.itemUuid,
    combat?.damage?.itemUuid, hud?.weaponOptions?.itemUuid, effects?.itemUuid, cardItemUuid];
  for (const uuid of uuids) {
    if (typeof uuid !== "string" || !uuid) continue;
    try {
      const item = foundry.utils.fromUuidSync(uuid);
      if (item?.documentName === "Item" && SUPPORTED_TYPES.has(item.type)) return item;
    } catch { /* Unloaded compendium UUIDs can require asynchronous resolution. */ }
  }
  const tools = flags?.["swade-tools"];
  if (!tools?.itemroll) return null;
  const scene = game.scenes.get(message.speaker?.scene);
  const token = scene?.tokens.get(tools.usevehicletoken ?? tools.usetoken ?? message.speaker?.token);
  const actor = token?.actor ?? game.actors.get(tools.usevehicle ?? tools.useactor) ?? message.speakerActor;
  const item = actor?.items.get(tools.itemroll);
  return item?.documentName === "Item" && SUPPORTED_TYPES.has(item.type) ? item : null;
}

export function chatTemplateToken(message, item) {
  const combat = message.flags?.["swade-better-combat"];
  const uuid = combat?.attack?.sourceTokenUuid ?? effectRollContext(message)?.tokenUuid;
  const speaker = message.speaker;
  const token = (uuid && foundry.utils.fromUuidSync(uuid)) || game.scenes.get(speaker?.scene)?.tokens.get(speaker?.token);
  return token?.actor && token.actor.uuid === item.actor?.uuid ? token : null;
}

export function mergePlacementTargets(existing, tokens) {
  const targets = new Map((existing ?? []).map(target => [target.uuid, target]));
  for (const token of tokens) targets.set(token.uuid, {...targets.get(token.uuid), uuid: token.uuid, name: token.name});
  return [...targets.values()];
}

export function canUsePlacementCard(message, user, item, actor) {
  if (!message || !user) return false;
  if (message.testUserPermission(user, "OWNER")) return true;
  if (matchesActivatedPower(message, user, item, actor)) return true;
  const offer = message.flags?.["swade-better-effects"]?.applicationTemplate;
  return !!(message.author?.isGM && item && actor && offer?.itemUuid === item.uuid && offer.actorUuid === actor.uuid
    && actor.testUserPermission(user, "OWNER") && (!message.whisper.length || message.whisper.includes(user.id)));
}

export function matchesActivatedPower(message, user, item, actor, token) {
  const activation = message?.flags?.["swade-better-combat"]?.activatedPower;
  return !!(activation && item?.type === "power" && activation.itemUuid === item.uuid && actor
    && activation.actorUuid === actor.uuid && (!token || !activation.tokenUuid || token.uuid === activation.tokenUuid)
    && actor.testUserPermission(user, "OWNER") && (message.author?.isGM || actor.testUserPermission(message.author, "OWNER"))
    && (user.isGM || !message.whisper?.length || message.whisper.includes(user.id)));
}

export async function addPlacementTargetsToMessage(messageId, tokens, user, item, actor, {areaTokens = []} = {}) {
  const message = game.messages.get(messageId);
  if (!canUsePlacementCard(message, user, item, actor)) return;
  const previous = pending.get(messageId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const update = {};
    if (tokens.length) {
      const targets = mergePlacementTargets(message.getFlag("swade", "targets"), tokens);
      update["flags.swade.targets"] = targets;
      const context = message.flags?.["swade-better-effects"]?.context;
      if (context) update["flags.swade-better-effects.context.targetUuids"] = [...new Set([...(context.targetUuids ?? []), ...targets.map(target => target.uuid)])];
    }
    if (areaTokens.length) update["flags.swade-better-templates.areaEffectTargets"] =
      [...new Set([...(message.getFlag("swade-better-templates", "areaEffectTargets") ?? []), ...areaTokens.map(token => token.uuid)])];
    if (Object.keys(update).length) await message.update(update);
  });
  pending.set(messageId, next);
  try { await next; } finally { if (pending.get(messageId) === next) pending.delete(messageId); }
}
