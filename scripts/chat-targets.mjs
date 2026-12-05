const pending = new Map();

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
