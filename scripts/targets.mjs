import {CATALOG} from "./data.mjs";
import {flagsMatch} from "./integrations.mjs";

const targetableTypes = new Set(CATALOG.filter(def => !def.passive).map(def => def.type));

export function targetMatches(entry, token, placer, actor) {
  if (entry.type === "evasion" && !["character", "npc"].includes((actor ?? token.actor)?.type)) return false;
  const ally = (placer?.disposition ?? 1) === token.disposition;
  if (entry.target === "placer" && placer?.uuid !== token.uuid
    || entry.target === "allies" && !ally
    || entry.target === "enemies" && ally
    || entry.target === "hostiles" && token.disposition !== CONST.TOKEN_DISPOSITIONS.HOSTILE) return false;
  return flagsMatch(token, entry.requiredFlags, entry.excludedFlags, placer, actor);
}

export function eligiblePlacementTargets(tokens, behaviors, placer) {
  const entries = behaviors.filter(entry => entry.enabled && targetableTypes.has(entry.type) && entry.triggers.length);
  if (!entries.length) return tokens;
  return tokens.filter(token => {
    const actor = token.actor;
    return actor && entries.some(entry => targetMatches(entry, token, placer, actor));
  });
}
