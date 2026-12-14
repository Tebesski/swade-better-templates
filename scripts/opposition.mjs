import {MODULE_ID, EFFECTS_ID, escapeHTML} from "./data.mjs";
import {t} from "./i18n.mjs";
import {targetMatches} from "./targets.mjs";

export function placementOpposition(behaviors, tokens, placer, castMessageId) {
  const entries = behaviors.filter(entry => entry.enabled && entry.type === "opposedRoll");
  if (!entries.length) return [];
  const remaining = new Set(tokens.filter(token => token.actor));
  const requests = [];
  for (const entry of entries) {
    const value = String(entry.system.tn ?? "").trim();
    const linked = !value || value === "@casting-trait";
    const targetNumber = /^[+-]?\d+$/.test(value) ? Number(value) : null;
    if (linked ? !castMessageId : !Number.isSafeInteger(targetNumber)) continue;
    const targetUuids = [];
    for (const token of remaining) if (targetMatches(entry, token, placer)) {
      targetUuids.push(token.uuid);
      remaining.delete(token);
    }
    if (targetUuids.length) {
      const trait = entry.system.trait?.trim();
      requests.push({...(linked ? {castMessageId} : {targetNumber}), targetUuids, ...(trait ? {trait} : {})});
    }
    if (!remaining.size) break;
  }
  return requests;
}

export function oppositionForTargets(requests, tokenUuids) {
  const uuids = new Set(tokenUuids);
  return requests.flatMap(request => {
    const targetUuids = request.targetUuids.filter(uuid => uuids.has(uuid));
    return targetUuids.length ? [{...request, targetUuids}] : [];
  });
}

export async function postStandaloneOpposition(requests, tokens, behaviors, region, actor, placer) {
  if (!requests.length) return;
  const damage = behaviors.filter(entry => entry.enabled && entry.type === "rollDamage" && entry.triggers.includes("onPlace"));
  const standalone = tokens.filter(token => !damage.some(entry => targetMatches(entry, token, placer)));
  const byUuid = new Map(standalone.map(token => [token.uuid, token]));
  const groups = Map.groupBy(oppositionForTargets(requests, byUuid.keys()), request => request.castMessageId ?? null);
  for (const [castMessageId, opposedRolls] of groups) {
    const cast = castMessageId && game.messages.get(castMessageId);
    if (castMessageId && !cast) continue;
    const whisper = cast?.whisper.length ? [...new Set([...cast.whisper, ...(!cast.blind ? [cast.author.id] : [])])] : [];
    const targets = opposedRolls.flatMap(request => request.targetUuids.map(uuid => ({uuid, name: byUuid.get(uuid).name})));
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({actor, token: placer, scene: region.parent}),
      flavor: escapeHTML(region.name), content: `<strong>${escapeHTML(t(`${MODULE_ID}.Opposition.Label`))}</strong>`,
      whisper, blind: !!cast?.blind, ...(cast ? {author: cast.author.id} : {}),
      flags: {[MODULE_ID]: {opposedRolls}, swade: {targets},
        [EFFECTS_ID]: {context: {version: 1, hasRoll: false, rollType: "other", roll: [],
          actorUuid: actor?.uuid, tokenUuid: placer?.uuid}}}
    });
  }
}
