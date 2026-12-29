import {t as sbsI18n} from "./i18n.mjs";
import {canUsePlacementCard} from "./chat-targets.mjs";
import {MODULE_ID, EFFECTS_ID, BEHAVIOR_TYPE, CATALOG, clone, escapeHTML as E, splitList, normalizeName, movementTypes, normalizeAutomation, TIME_UNITS} from "./data.mjs";
import {effectsAPI, isPlacerActor, playTemplateSound, resolveEffects} from "./integrations.mjs";
import {behaviorEventMatches, combatantScene, combatIncludesScene} from "./turn-triggers.mjs";
import {codeTrusted} from "./library.mjs";
import {templateDamageFlags} from "./damage-types.mjs";
import {movementDestination} from "./geometry.mjs";
import {expandTraitFormula, numericFormula, traitKey} from "./formulas.mjs";
import {applyCastDamageOptions, registerDamageChat} from "./damage-chat.mjs";
import {placementTokens, registerCoverHooks} from "./cover.mjs";
import {handleDamageDialog, requestDamageDialog} from "./damage-dialog.mjs";
import {targetMatches} from "./targets.mjs";
import {registerEvasionHooks} from "./evasion.mjs";
import {AREA_EFFECT_FLAG, registerProneDamage} from "./prone-damage.mjs";
import {oppositionForTargets} from "./opposition.mjs";

const queues = new Map();
const actorQueues = new Map();
const movingTokens = new Map();
const pendingEvents = new Map();
const sharedBehaviors = new Set([sbsI18n("swade-better-templates.UI.rollDamage_fee911778b"), sbsI18n("swade-better-templates.UI.requestRoll_4d0c58c752"), "chatMessage"]);
const passiveBehaviors = new Set(CATALOG.filter(entry => entry.passive).map(entry => entry.type));
const placementOnlyBehaviors = new Set(CATALOG.filter(entry => entry.placementOnly).map(entry => entry.type));
const effectFreeBehaviors = new Set([...passiveBehaviors, "rollDamage", "rollDice", "rollTrait",
  ...placementOnlyBehaviors, "requestRoll", "chatMessage", "scrollingText", "move", "playSound", "removeEffect"]);
const messageMode = mode => ({publicroll: "public", gmroll: "gm", blindroll: "blind", selfroll: "self"})[mode] ?? mode;
export const isActiveGM = () => game.user.isGM && (!game.users.activeGM || game.users.activeGM.id === game.user.id);
export const automationBehavior = region => region?.behaviors.find(b => b.type === BEHAVIOR_TYPE);
export function runtimeAutomation(region) {
  const automation = automationBehavior(region)?.system.automation;
  if (automation?.behaviors.some(b => b.type === "choiceSet" || b.type === "addNote" || b.type === "restrict" && !Array.isArray(b.system.traits))) {
    return normalizeAutomation(automation);
  }
  return automation;
}
async function mutateEffects(actor, work) {
  const previous = actorQueues.get(actor.uuid) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  actorQueues.set(actor.uuid, next);
  try { return await next; } finally { if (actorQueues.get(actor.uuid) === next) actorQueues.delete(actor.uuid); }
}
export function registerBehaviorModel() {
  class BetterTemplatesBehavior extends foundry.data.regionBehaviors.RegionBehaviorType {
    static defineSchema() {
      const f = foundry.data.fields;
      return {events: this._createEventsField({initial: Object.values(CONST.REGION_EVENTS).filter(e => e.startsWith("token"))}), automation: new f.ObjectField(), itemUuid: new f.StringField(), placerTokenUuid: new f.StringField(), ownerId: new f.StringField()};
    }
    async _handleRegionEvent(event) {
      if (isActiveGM() && this.behavior.active) await dispatchRegionEvent(this.region, event);
    }
    static events = {
      [CONST.REGION_EVENTS.BEHAVIOR_DEACTIVATED]: async function () { if (isActiveGM()) await cleanupRegionEffects(this.region); },
      [CONST.REGION_EVENTS.BEHAVIOR_ACTIVATED]: async function () { if (isActiveGM()) await initializeInsideTokens(this.region); }
    };
  }
  CONFIG.RegionBehavior.dataModels[BEHAVIOR_TYPE] = BetterTemplatesBehavior;
  CONFIG.RegionBehavior.typeLabels[BEHAVIOR_TYPE] = "SWADE Better Templates";
  CONFIG.RegionBehavior.typeIcons ??= {}; CONFIG.RegionBehavior.typeIcons[BEHAVIOR_TYPE] = "fa-solid fa-wand-magic-sparkles";
}
export function buildBehaviorData(automation, {itemUuid = "", placerTokenUuid = "", ownerId = "", actor} = {}) {
  const enabled = automation.behaviors.filter(b => b.enabled);
  const data = [];
  if (enabled.some(b => !passiveBehaviors.has(b.type) && !placementOnlyBehaviors.has(b.type))) {
    data.push({name: sbsI18n("swade-better-templates.UI.BetterTemplatesAutomation_6531f32185"), type: BEHAVIOR_TYPE, system: {automation: clone(automation), itemUuid, placerTokenUuid, ownerId}});
  }
  for (const entry of enabled) {
    if (entry.type === "adjustDarkness") data.push({name: entry.label || sbsI18n("swade-better-templates.UI.AdjustDarknessLevel_026f752f58"), type: "adjustDarknessLevel", system: {mode: entry.system.mode, modifier: numericFormula(entry.system.modifier, actor, {min: 0, max: 1, roundDown: false})}});
    if (entry.type === "difficultTerrain") {
      const multiplier = numericFormula(entry.system.multiplier, actor, {min: 0, max: 5, roundDown: false});
      const selected = entry.system.actions ?? [];
      const difficulties = Object.fromEntries(movementTypes().map(([key]) => [key, !selected.length || selected.includes(key) ? multiplier : 1]));
      data.push({name: entry.label || sbsI18n("swade-better-templates.UI.DifficultTerrain_956716de0e"), type: "modifyMovementCost", system: {difficulties}});
    }
  }
  return data;
}
export async function dispatchRegionEvent(region, event) {
  const token = event.data?.token?.document ?? event.data?.token;
  if (!isActiveGM() || !token?.actor || !automationBehavior(region)?.active) return;
  const automation = runtimeAutomation(region);
  if (!automation?.enabled) return;
  const forced = movingTokens.has(`${region.uuid}:${token.uuid}`);
  let relevant = false;
  let shared = false;
  for (const entry of automation.behaviors) {
    if (!entry.enabled || passiveBehaviors.has(entry.type) || placementSound(entry, event.name)) continue;
    const triggered = triggeredBy(entry, event.name);
    relevant ||= triggered || removesOnExit(entry, event.name);
    if (triggered && sharedBehaviors.has(entry.type)) {
      shared = true;
      break;
    }
  }
  if (!relevant) return;
  if (!shared) {
    return queueEvent(region, token, event, forced);
  }
  const batchKey = `${region.uuid}:${event.name}:${event.user?.id ?? ""}`;
  let batch = pendingEvents.get(batchKey);
  if (!batch || batch.tokenIds.has(token.id)) {
    batch = {events: [], tokenIds: new Set(), runs: new Map(), done: Promise.withResolvers()};
    pendingEvents.set(batchKey, batch);
    const group = batch;
    setTimeout(async () => {
      if (pendingEvents.get(batchKey) === group) pendingEvents.delete(batchKey);
      const result = await Promise.allSettled(group.events.map(trigger => queueEvent(region, trigger.token, trigger.event, trigger.forced, group)));
      group.done.resolve(result);
    }, 0);
  }
  batch.tokenIds.add(token.id);
  batch.events.push({token, event, forced});
  return batch.done.promise;
}
async function queueEvent(region, token, event, forced, batch) {
  const key = `${region.uuid}:${token.id}`;
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => processEvent(region, token, event, forced, batch));
  queues.set(key, next);
  try { await next; } finally { if (queues.get(key) === next) queues.delete(key); }
}
function triggeredBy(entry, name) {
  if (placementOnlyBehaviors.has(entry.type)) return false;
  return behaviorEventMatches(entry, name)
    || (name === "tokenEnter" || name === "sbtInitialInside") && entry.triggers.includes("whileWithin");
}
const placementSound = (entry, event) => entry.type === "playSound" && event === "onPlace";

export async function playPlacementSounds(region, tokens, actor, placer) {
  const entries = runtimeAutomation(region)?.behaviors ?? [];
  await Promise.allSettled(entries.filter(entry => entry.enabled && placementSound(entry, "onPlace") && triggeredBy(entry, "onPlace")
    && (entry.target === "all" && !entry.requiredFlags?.length && !entry.excludedFlags?.length
      || tokens.some(token => targetMatches(entry, token, placer))))
    .map(async entry => playRegionSound(region, entry, actor)));
}

function removesOnExit(entry, name) {
  return name === "tokenExit" && (entry.type === "addCover" || entry.type === "restrict" || entry.type === "addEffect" && entry.system.removeOnExit);
}
async function processEvent(region, token, event, forced, batch) {
  if (!region.parent.regions.has(region.id)) return;
  const automation = runtimeAutomation(region);
  if (!automation?.enabled) return;
  for (const entry of automation.behaviors) {
    if (!entry.enabled || passiveBehaviors.has(entry.type) || placementSound(entry, event.name)) continue;
    try {
      if (removesOnExit(entry, event.name)) await removeManagedEffects(region, token.actor, entry.id, token.id, entry);
      if (!triggeredBy(entry, event.name) || forced && entry.type === "move") continue;
      const shared = batch && sharedBehaviors.has(entry.type);
      if (shared && batch.runs.has(entry.id)) { await batch.runs.get(entry.id).catch(() => {}); continue; }
      const placer = regionPlacer(region);
      if (!targetMatches(entry, token, placer)) continue;
      if (shared) {
        const targets = batch.events.flatMap(trigger => trigger.token === token || targetMatches(entry, trigger.token, placer) ? [trigger.token] : []);
        const run = executeBehavior(entry, {region, token, event, targets});
        batch.runs.set(entry.id, run);
        await run;
      } else await executeBehavior(entry, {region, token, event});
    } catch (error) { console.error(`${MODULE_ID} | ${entry.type} in ${region.name}`, error); ui.notifications.error(sbsI18n("swade-better-templates.UI.BetterTemplates_ae8264d6b7", {p0: (entry.label || entry.type), p1: (error.message)})); }
  }
}
function regionPlacer(region) {
  const model = automationBehavior(region)?.system;
  return model?.placerTokenUuid ? foundry.utils.fromUuidSync(model.placerTokenUuid) : null;
}
async function effectData(entry) {
  const effects = clone(entry.system.effects ?? []);
  if (entry.system.effectUuid) effects.push(...await resolveEffects(entry.system.effectUuid));
  return effects;
}
function restrictionDescription(data) {
  const traits = (data.restriction === "all" ? ["*"] : splitList(data.traits)).map(trait => {
    if (trait === "*") return sbsI18n("swade-better-templates.UI.Alltraits_aa536d0ad8");
    const name = game.i18n.localize(CONFIG.SWADE.attributes[trait]?.long ?? trait);
    return data.linkedAttributes?.includes(trait) ? `${name} (including all linked skills)` : name;
  });
  const flags = splitList(data.rollFlags);
  return [
    traits.length ? `<p><strong>${sbsI18n("swade-better-templates.UI.Restrictedtraits_4a5fc4825b")}</strong> ${E(traits.join(", "))}</p>` : "",
    flags.length ? `<p><strong>${sbsI18n("swade-better-templates.UI.Restrictedrollflags_f0a6cd0c31")}</strong> ${E(flags.join(", "))}</p>` : ""
  ].join("");
}
async function applyManagedEffects(region, token, entry, sources, sourceActor) {
  const actor = token.actor;
  return mutateEffects(actor, async () => {
    if (!region.parent.regions.has(region.id)) return;
    if (actor.effects.some(effect => effect.active && effect.getFlag(MODULE_ID, "regionUuid") === region.uuid && effect.getFlag(MODULE_ID, "behaviorId") === entry.id)) return;
    const combat = game.combats.find(c => c.started && combatIncludesScene(c, region.parent.id)) ?? null;
    const data = sources.map(effect => {
      const source = clone(effect);
      for (const key of ["_id", "_stats", "folder", "sort"]) delete source[key];
      source.transfer = false;
      source.disabled = false;
      source.origin = automationBehavior(region).system.itemUuid || null;
      source.start = CONFIG.ActiveEffect.documentClass.getEffectStart(combat);
      source.duration = {...source.duration, expired: false};
      if (entry.system.duration?.enabled) {
        const {amount, unit} = entry.system.duration;
        const units = Object.hasOwn(TIME_UNITS, unit) ? unit : "rounds";
        source.duration = {value: numericFormula(amount, sourceActor, {min: 1}), units, expiry: null, expired: false};
      }
      source.flags ??= {};
      if (entry.system.duration?.enabled) {
        // Better Effects defaults ordinary seconds-based effects to rounds.
        // This duration was explicitly selected in the template builder.
        source.flags["swade-better-powers"] = {...source.flags["swade-better-powers"], preserveDurationUnits: true};
      }
      source.flags[MODULE_ID] = {...source.flags[MODULE_ID], regionUuid: region.uuid, behaviorId: entry.id, tokenUuid: token.uuid, effectReference: entry.system.effectUuid ?? ""};
      if (entry.system.duration?.enabled && !entry.system.removeOnExit) source.flags[MODULE_ID].persistAfterRegion = true;
      if (entry.system.effectUuid && !entry.system.effectUuid.startsWith("status:")) source.flags[EFFECTS_ID] = {...source.flags[EFFECTS_ID], templateUuid: entry.system.effectUuid};
      return source;
    });
    if (data.length) {
      const created = await actor.createEmbeddedDocuments("ActiveEffect", data);
      if (!region.parent.regions.has(region.id)) await actor.deleteEmbeddedDocuments("ActiveEffect", created.filter(e => actor.effects.has(e.id)).map(e => e.id));
    }
  });
}
export async function removeManagedEffects(region, actor, behaviorId = null, leavingTokenId = null, entry = null) {
  const matches = effect => effect.getFlag(MODULE_ID, "regionUuid") === region.uuid
    && (behaviorId ? effect.getFlag(MODULE_ID, "behaviorId") === behaviorId : !effect.getFlag(MODULE_ID, "persistAfterRegion"));
  if (!actorQueues.has(actor.uuid) && !actor.effects.some(matches)) return;
  return mutateEffects(actor, async () => {
    // A linked actor remains affected while another of its tokens stays in the region.
    if (leavingTokenId) {
      const placer = entry ? regionPlacer(region) : null;
      for (const token of region.tokens) {
        if (token.id !== leavingTokenId && token.actor?.uuid === actor.uuid && (!entry || targetMatches(entry, token, placer))) return;
      }
    }
    const ids = actor.effects.filter(matches).map(e => e.id);
    if (ids.length) await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
  });
}
function effectActors() {
  const actors = new Map(game.actors.map(a => [a.uuid, a]));
  for (const scene of game.scenes) for (const token of scene.tokens) {
    if (token.actorLink) continue;
    const actor = token.actor;
    if (actor) actors.set(actor.uuid, actor);
  }
  return actors.values();
}
export async function cleanupRegionEffects(region) {
  const placed = region.getFlag(MODULE_ID, "managed")?.resolvedAutomation;
  const current = automationBehavior(region)?.system.automation;
  // Damage and passive templates need no actor scan. Check both snapshots in
  // case a placed behavior was replaced or removed after applying an effect.
  if (placed?.behaviors?.every(entry => effectFreeBehaviors.has(entry.type))
    && (!current || current.behaviors?.every(entry => effectFreeBehaviors.has(entry.type)))) return;
  const removals = Array.from(effectActors(), actor => removeManagedEffects(region, actor));
  await Promise.all(removals);
}
export async function cleanupRemovedNotes(region) {
  const behavior = automationBehavior(region);
  const automation = behavior?.system.automation;
  const removed = automation?.behaviors.filter(entry => entry.type === "addNote");
  if (!removed?.length) return;
  for (const actor of effectActors()) for (const entry of removed) await removeManagedEffects(region, actor, entry.id);
  await behavior.update({"system.automation.behaviors": automation.behaviors.filter(entry => entry.type !== "addNote")});
}
export async function initializeInsideTokens(region) {
  if (!runtimeAutomation(region)) return;
  for (const token of region.tokens) await dispatchRegionEvent(region, {name: "sbtInitialInside", data: {token}});
  for (const actor of new Set([...region.tokens].map(token => token.actor).filter(Boolean))) {
    const updates = actor.effects.contents.flatMap(effect => {
      const data = effect.flags[MODULE_ID];
      if (data?.regionUuid !== region.uuid || !["traits", "all"].includes(data.restriction) || effect._source.description) return [];
      const description = restrictionDescription(data);
      return description ? [{_id: effect.id, description}] : [];
    });
    if (updates.length) await actor.updateEmbeddedDocuments("ActiveEffect", updates);
  }
}
async function sendVisual(region, payload) {
  const users = game.users.filter(user => user.active);
  const data = {...payload, regionUuid: region.uuid, sceneId: region.parent.id};
  const results = await Promise.allSettled(users.map(async user => {
    if (user.id === game.user.id) return handleVisual(data, {user: game.user});
    let timer;
    try {
      return await Promise.race([user.query(`${MODULE_ID}.visual`, data, {timeout: 5000}), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(sbsI18n("swade-better-templates.UI.Visualrecipientdisconnectedordidnot_3a12c501f6"))), 5000); })]);
    } finally { clearTimeout(timer); }
  }));
  for (const result of results) if (result.status === "rejected") console.warn(`${MODULE_ID} | Visual delivery failed`, result.reason);
}

function playRegionSound(region, entry, actor) {
  const {path, volume, loop} = entry.system;
  if (!path) return;
  void sendVisual(region, {kind: "sound", entryId: entry.id, path,
    volume: numericFormula(volume, actor, {min: 0, max: 1, roundDown: false}), loop})
    .catch(error => console.warn(`${MODULE_ID} | Region sound`, error));
}
function powerTrappingFlags(item, powerTrappings) {
  if (!powerTrappings) return [];
  return (effectsAPI()?.getFlags(item, undefined, {powerTrappings}) ?? []).filter(flag => flag.startsWith("trapping-"));
}

function recipientFor(token, requested = sbsI18n("swade-better-templates.UI.owner_4c1029697e")) {
  if (requested === "gm") return game.user;
  return game.users.find(u => u.active && !u.isGM && token.actor.testUserPermission(u, "OWNER")) ?? game.user;
}
async function interactive(kind, entry, context) {
  const recipient = recipientFor(context.token, entry.system.recipient);
  const data = {kind, regionUuid: context.region.uuid, tokenUuid: context.token.uuid, entryId: entry.id};
  return recipient.id === game.user.id ? handleInteractive(data, {user: game.user}) : recipient.query(`${MODULE_ID}.interactive`, data, {timeout: 120000});
}
export async function executeBehavior(entry, context) {
  const {region, token, event} = context, actor = token.actor, s = entry.system;
  const model = automationBehavior(region)?.system;
  if (!model || !region.parent.regions.has(region.id)) return;
  const placerUuid = model.placerTokenUuid;
  const [item, placer] = await Promise.all([model.itemUuid, placerUuid].map(uuid => uuid ? fromUuid(uuid).catch(() => null) : null));
  if (!region.parent.regions.has(region.id)) return;
  const sourceActor = region.getFlag(MODULE_ID, "managed")?.activatedPower ? placer?.actor ?? actor : item?.actor ?? placer?.actor ?? actor;
  const powerTrappings = region.getFlag(MODULE_ID, "managed")?.powerTrappings;
  if (entry.type === "addEffect") return applyManagedEffects(region, token, entry, await effectData(entry), sourceActor);
  if (entry.type === "removeEffect") {
    const reference = s.effect, status = reference.startsWith("status:") ? reference.slice(7) : reference;
    if (!reference.trim()) return;
    let sourceName = reference;
    if (reference.includes(".")) sourceName = (await fromUuid(reference).catch(() => null))?.name ?? reference;
    return mutateEffects(actor, async () => {
      const ids = actor.effects.filter(effect => effect.uuid === reference || effect.origin === reference
        || effect.getFlag(EFFECTS_ID, "templateUuid") === reference || effect.getFlag(MODULE_ID, "effectReference") === reference
        || effect.statuses.has(status) || normalizeName(effect.name) === normalizeName(sourceName) || effectsAPI()?.getFlags(effect)?.includes(reference)).map(e => e.id);
      if (ids.length) return actor.deleteEmbeddedDocuments("ActiveEffect", ids);
    });
  }
  if (entry.type === "restrict" && (s.traits.length || s.rollFlags.trim())) {
    const restriction = {restriction: "traits", traits: s.traits, linkedAttributes: s.linkedAttributes, rollFlags: splitList(s.rollFlags)};
    return applyManagedEffects(region, token, entry, [{
      name: s.label || sbsI18n("swade-better-templates.UI.Restricted_a00571bcb2"), description: restrictionDescription(restriction),
      img: "icons/svg/net.svg", type: "base", system: {changes: []}, flags: {[MODULE_ID]: restriction}
    }]);
  }
  if (entry.type === "requestRoll") {
    const api = effectsAPI();
    if (!api?.buildRollRequest || !api?.generateRollRequest) throw new Error(sbsI18n("swade-better-templates.UI.EnabletheupdatedSWADEBetterEffects_68f8caa701"));
    if (!s.request.trait) return;
    const request = api.buildRollRequest({...s.request, tn: numericFormula(s.request.tn, sourceActor),
      flags: splitList([...splitList(s.request.flags), ...powerTrappingFlags(item, powerTrappings)])});
    return api.generateRollRequest(request);
  }
  if (entry.type === "rollDice" || entry.type === "rollDamage") {
    const DamageRoll = CONFIG.Dice.rolls.find(cls => cls.name === "DamageRoll") ?? Roll;
    const RollClass = entry.type === "rollDamage" ? DamageRoll : Roll;
    const targets = context.targets?.length ? context.targets : [token];
    const targetUuids = targets.map(target => target.uuid);
    const expanded = expandTraitFormula(s.formula, sourceActor, {roll: true});
    const formula = /[/.]/.test(expanded) ? `floor(${expanded})` : expanded;
    const roll = new RollClass(formula, {...sourceActor.getRollData(), actor: actor.getRollData(), placer: sourceActor.getRollData(), item: item?.getRollData?.() ?? {}});
    const rollFlags = entry.type === "rollDamage" ? templateDamageFlags(s, effectsAPI(), item?.flags?.[EFFECTS_ID]?.excludedTags) : splitList(s.flags);
    if (rollRestricted(sourceActor, null, {item, effectFlags: rollFlags, powerTrappings, excludedDamageTypes: splitList(s.excludedDamageTypes)}, entry.type === "rollDamage" ? "damage" : "dice")) return;
    const flags = {[MODULE_ID]: {regionUuid: region.uuid, targetTokenUuid: token.uuid, targetTokenUuids: targetUuids, behaviorId: entry.id}};
    const api = effectsAPI();
    const card = event.name === "onPlace" && game.messages.get(region.getFlag(MODULE_ID, "chatMessageId"));
    const owner = game.users.get(model.ownerId);
    const opposedRolls = entry.type === "rollDamage" && oppositionForTargets(event.data?.opposedRolls ?? [], targetUuids);
    if (opposedRolls?.length) flags[MODULE_ID].opposedRolls = opposedRolls;
    // Keeping a private damage rule on a public cast card would expose its result.
    // An explicit response belongs on the damage card created by this placement.
    const inline = !!(!opposedRolls?.length && api?.saveTemplateDamage && card?.isContentVisible && canUsePlacementCard(card, owner, item, sourceActor)
      && messageMode(s.rollMode) === "public");
    if (entry.type === "rollDamage") {
      if (entry.damageAdjustments?.length) flags[MODULE_ID].damageAdjustments = entry.damageAdjustments;
      roll.ap = numericFormula(s.ap, sourceActor, {min: 0});
      roll.isHeavyWeapon = s.isHeavyWeapon === true;
      api?.tagRoll(roll, [AREA_EFFECT_FLAG, ...rollFlags], {actor: sourceActor, item, token: placer, targetUuids,
        deferDamage: inline, inlineDamage: inline, powerTrappings, excludedDamageTypes: splitList(s.excludedDamageTypes)});
      const damageContext = roll.options[EFFECTS_ID];
      if (damageContext) {
        damageContext.targetUuids = targetUuids;
        damageContext.isHeavyWeapon = roll.isHeavyWeapon;
        flags[EFFECTS_ID] = {context: damageContext};
      }
      flags.swade = {ap: roll.ap, targets: targets.map(target => ({name: target.name, uuid: target.uuid}))};
    }
    else if (effectsAPI()) flags[EFFECTS_ID] = {context: {version: 1, hasRoll: true, rollType: "dice",
      roll: splitList([...splitList(s.flags), ...powerTrappingFlags(item, powerTrappings)]),
      actorUuid: sourceActor.uuid, tokenUuid: placer?.uuid ?? token.uuid, itemUuid: item?.uuid ?? null}};
    if (entry.type === "rollDamage") {
      return requestDamageDialog({regionUuid: region.uuid, actorUuid: sourceActor.uuid,
        itemUuid: item?.uuid, tokenUuid: (placer ?? token).uuid,
        targetUuids, roll: roll.toJSON(), flags, excludedDamageTypes: splitList(s.excludedDamageTypes), messageMode: messageMode(s.rollMode),
        flavor: E(s.flavor || `${region.name} → ${targets.map(target => target.name).join(", ")}`),
        title: `${region.name} ${game.i18n.localize("SWADE.Dmg")}`,
        inlineMessageId: inline ? card.id : null,
        inlineLabel: s.flavor || `${region.name} · ${game.i18n.localize("SWADE.Dmg")}`}, owner);
    }
    await roll.evaluate();
    return roll.toMessage({speaker: ChatMessage.getSpeaker({actor: sourceActor, token: placer ?? token}), flavor: E(s.flavor || `${region.name} → ${targets.map(target => target.name).join(", ")}`), flags}, {messageMode: messageMode(s.rollMode)});
  }
  if (entry.type === "rollTrait") return interactive("trait", entry, context);
  if (entry.type === "scrollingText") return sendVisual(region, {kind: "scroll", tokenUuid: token.uuid, text: s.text, color: s.color, duration: numericFormula(s.duration, sourceActor, {min: 100})});
  if (entry.type === "playSound") return playRegionSound(region, entry, sourceActor);
  if (entry.type === "executeMacro" || entry.type === "executeScript") {
    if (!await codeTrusted(entry)) throw new Error(sbsI18n("swade-better-templates.UI.AGMmustsavethisscript_cd45e84a41"));
    if (entry.type === "executeMacro") {
      const macro = await fromUuid(s.macroUuid);
      if (!macro || macro.documentName !== "Macro") throw new Error(sbsI18n("swade-better-templates.UI.Macronotfound_27465943e4"));
      return macro.execute({token: token.object ?? token, actor, region, item, event, choice: context.choice}, {promptApproval: true});
    }
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    return new AsyncFunction("token", "actor", "region", "item", "event", "choice", s.script)(token.object ?? token, actor, region, item, event, context.choice);
  }
  if (entry.type === "move") {
    const destination = movementDestination(token, region, {mode: s.mode, direction: s.mode === "direction" ? numericFormula(s.direction, sourceActor) : 0, distance: numericFormula(s.distance, sourceActor, {min: 0})});
    if (!destination) return;
    const key = `${region.uuid}:${token.uuid}`;
    const marker = {};
    movingTokens.set(key, marker);
    const release = () => { if (movingTokens.get(key) === marker) movingTokens.delete(key); };
    try {
      return await token.move(destination, {constrainOptions: {ignoreWalls: !s.walls, ignoreCost: true}});
    } finally { release(); }
  }
  if (entry.type === "chatMessage") {
    const content = await foundry.applications.ux.TextEditor.implementation.enrichHTML(s.text, {async: true, relativeTo: item});
    const data = {content, speaker: ChatMessage.getSpeaker({actor, token}), flags: {[MODULE_ID]: {regionUuid: region.uuid}}};
    return ChatMessage.create(data, {messageMode: messageMode(s.rollMode)});
  }
}
export async function handleInteractive(data, {user: sender}) {
  if (!sender?.isGM) throw new Error(sbsI18n("swade-better-templates.UI.OnlyaGMmayrequesta_f517f7bab5"));
  const region = await fromUuid(data.regionUuid), token = await fromUuid(data.tokenUuid);
  const entry = runtimeAutomation(region)?.behaviors.find(b => b.id === data.entryId && b.enabled);
  if (!entry || !token?.actor?.isOwner || token.parent.id !== region.parent.id) return null;
  const s = entry.system, actor = token.actor;
  if (data.kind !== "trait" || entry.type !== "rollTrait") return null;
  let trait = s.trait;
  if (trait.includes(".")) trait = (await fromUuid(trait).catch(() => null))?.name ?? trait;
  const attr = Object.entries(CONFIG.SWADE.attributes).find(([key, value]) => [key, game.i18n.localize(value.long)].some(name => normalizeName(name) === normalizeName(trait)))?.[0];
  const skill = actor.items.find(i => i.type === "skill" && [i.name, i.system.swid].some(name => normalizeName(name) === normalizeName(trait)));
  const model = automationBehavior(region).system;
  const item = await fromUuid(model.itemUuid).catch(() => null);
  const placer = model.placerTokenUuid ? await fromUuid(model.placerTokenUuid).catch(() => null) : null;
  const sourceActor = region.getFlag(MODULE_ID, "managed")?.activatedPower ? placer?.actor ?? actor : item?.actor ?? placer?.actor ?? actor;
  const tn = numericFormula(s.tn, sourceActor, {min: 1});
  const powerTrappings = region.getFlag(MODULE_ID, "managed")?.powerTrappings;
  const options = {suppressChat: !s.prompt, effectFlags: splitList([...splitList(s.flags), ...powerTrappingFlags(item, powerTrappings)]),
    additionalMods: [{label: region.name, value: numericFormula(s.modifier, sourceActor)}], flavour: `${region.name} · TN ${tn}`};
  let roll = attr ? await actor.rollAttribute(attr, options) : skill ? await actor.rollSkill(skill.id, options) : await actor.makeUnskilledAttempt(options);
  if (!roll) return null;
  if (!s.prompt) { await roll.evaluate(); await roll.toMessage({speaker: ChatMessage.getSpeaker({actor, token}), flavor: E(`${trait} · ${region.name} · TN ${tn}`)}, {messageMode: messageMode(s.rollMode)}); }
  const total = Number(roll.total ?? roll.roll?.total);
  return Number.isFinite(total) ? {total, success: total >= tn, raises: Math.max(0, Math.floor((total - tn) / 4))} : null;
}
const sounds = new Map();
function stopSounds(prefix = "") {
  const stopping = [];
  for (const [key, playback] of sounds) {
    if (!key.startsWith(prefix)) continue;
    sounds.delete(key);
    playback.controller.abort();
    if (playback.sound) stopping.push(playback.sound.stop());
  }
  return Promise.allSettled(stopping);
}
export async function handleVisual(data, {user: sender}) {
  if (!sender?.isGM) return;
  if (data.kind === "stop") return stopSounds(`${data.regionUuid}:`);
  if (canvas.scene?.id !== data.sceneId) return;
  if (data.kind === "scroll") {
    const token = await fromUuid(data.tokenUuid);
    if (token?.object?.visible) {
      try { await canvas.interface.createScrollingText(token.object.center, data.text, {duration: data.duration, fill: data.color, fontSize: 28, stroke: "#000000", strokeThickness: 4}); }
      catch (error) { if (canvas.ready && canvas.scene?.id === data.sceneId) throw error; }
    }
  }
  if (data.kind === "sound" && data.path) {
    const key = `${data.regionUuid}:${data.entryId}`;
    const previous = sounds.get(key);
    const playback = {controller: new AbortController()};
    sounds.set(key, playback);
    try {
      previous?.controller.abort();
      await previous?.sound?.stop();
      if (sounds.get(key) !== playback) return;
      const sound = await playTemplateSound(data.path, {volume: data.volume, loop: data.loop, signal: playback.controller.signal});
      if (sounds.get(key) !== playback) await sound?.stop();
      else if (data.loop) playback.sound = sound;
    } finally {
      if (sounds.get(key) === playback && !playback.sound) sounds.delete(key);
    }
  }
}
export const stopRegionSounds = region => {
  const behaviors = runtimeAutomation(region)?.behaviors ?? region.getFlag(MODULE_ID, "managed")?.resolvedAutomation?.behaviors ?? [];
  if (!behaviors.some(b => b.enabled && b.type === "playSound" && b.system.loop)) return Promise.resolve();
  return sendVisual(region, {kind: "stop"});
};
function rollRestricted(actor, trait, options, kind = sbsI18n("swade-better-templates.UI.trait_982055e51c")) {
  const effects = actor?.effects.filter(effect => effect.active && ["traits", "all"].includes(effect.getFlag(MODULE_ID, "restriction"))) ?? [];
  if (!effects.length) return false;
  const isAttribute = kind === "trait" && typeof trait === "string";
  const attribute = isAttribute ? trait : trait?.system?.attribute;
  const keys = isAttribute ? [traitKey(trait), traitKey(game.i18n.localize(CONFIG.SWADE.attributes[trait]?.long ?? trait))]
    : [traitKey(trait?.name), traitKey(trait?.system?.swid)].filter(Boolean);
  const api = effectsAPI();
  let flags;
  const blocked = effects.some(effect => {
    const data = effect.flags[MODULE_ID];
    if (kind === "trait") {
      if (data.restriction === "all" || splitList(data.traits).some(name => name === "*" || keys.includes(traitKey(name)))) return true;
      if (trait?.system && data.linkedAttributes?.includes(attribute)) return true;
    }
    if (!data.rollFlags?.length) return false;
    flags ??= new Set(api?.makeRollContext?.(actor, options.item, options.effectFlags ?? [], {
      kind, attribute, skill: isAttribute ? null : trait, powerTrappings: options.powerTrappings ?? options.sbpPowerTrappings,
      excludedDamageTypes: options.excludedDamageTypes
    }).roll ?? [kind, ...keys, ...(options.effectFlags ?? [])].map(traitKey));
    return data.rollFlags.some(flag => flags.has(api?.normalizeFlag(flag) ?? traitKey(flag)));
  });
  if (blocked) ui.notifications.warn(sbsI18n("swade-better-templates.UI.Thisrollisrestrictedbya_7ac4265004"));
  return blocked;
}

export function registerRuntimeHooks() {
  registerDamageChat();
  registerCoverHooks();
  registerEvasionHooks();
  registerProneDamage();
  CONFIG.queries[`${MODULE_ID}.interactive`] = handleInteractive;
  CONFIG.queries[`${MODULE_ID}.damageDialog`] = handleDamageDialog;
  CONFIG.queries[`${MODULE_ID}.visual`] = handleVisual;
  const restrictTrait = (actor, trait, _roll, _modifiers, options = {}) => {
    if (rollRestricted(actor, trait, options)) return false;
  };
  Hooks.on("swadePreRollAttribute", restrictTrait); Hooks.on("swadePreRollSkill", restrictTrait);
  Hooks.once("setup", () => {
    const combatPrototype = CONFIG.Combat.documentClass.prototype;
    for (const [method, eventName] of [["_onStartTurn", "sbtPlacerTurnStart"], ["_onEndTurn", "sbtPlacerTurnEnd"]]) {
      const originalTurn = combatPrototype[method];
      combatPrototype[method] = async function (combatant, context) {
        await originalTurn.call(this, combatant, context);
        if (!isActiveGM() || !combatant?.actor) return;
        for (const region of combatantScene(this, combatant)?.regions ?? []) {
          const behavior = automationBehavior(region);
          if (!behavior?.active || !runtimeAutomation(region)?.behaviors.some(entry => entry.enabled && behaviorEventMatches(entry, eventName))) continue;
          const placer = behavior.system.placerTokenUuid ? foundry.utils.fromUuidSync(behavior.system.placerTokenUuid) : null;
          if (!isPlacerActor(combatant, placer)) continue;
          await Promise.all(placementTokens(region).map(token => dispatchRegionEvent(region, {
            name: eventName, data: {token, combat: this, ...context}
          })));
        }
      };
    }
    const prototype = CONFIG.Item.documentClass.prototype;
    const original = prototype.rollDamage;
    if (!original) return;
    prototype.rollDamage = async function (options = {}) {
      if (rollRestricted(this.actor, null, {...options, item: this}, "damage")) return null;
      return original.call(this, applyCastDamageOptions(this, options));
    };
  });
  Hooks.on("canvasTearDown", () => stopSounds());
}
