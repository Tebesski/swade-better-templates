import {t as sbsI18n} from "./i18n.mjs";
import {MODULE_ID, EFFECTS_ID, FLAG_SCOPE, SHAPES, readCastAutomation, readRegionAutomation, clone, durationSeconds, combatExpiry, combatHasExpired, escapeHTML as E} from "./data.mjs";
import {automationBehavior, buildBehaviorData, cleanupRegionEffects, initializeInsideTokens, isActiveGM, runtimeAutomation, stopRegionSounds, dispatchRegionEvent, playPlacementSounds} from "./runtime.mjs";
import {fittedLights, placementDistance, regionBounds, regionCenter, regionOutline} from "./geometry.mjs";
import {numericFormula} from "./formulas.mjs";
import {registerPlacementPreview, templateAppearance} from "./placement.mjs";
import {placementTokens, selectPlacementTokens} from "./cover.mjs";
import {addPlacementTargetsToMessage, canUsePlacementCard, matchesActivatedPower} from "./chat-targets.mjs";
import {attachmentCandidate, registerSmallBlastContainment} from "./token-area.mjs";
import {hasActivePowerTimer, linkedPowerTimer, registerPowerMaintenance} from "./power-maintenance.mjs";
import {combatIncludesScene} from "./turn-triggers.mjs";
import {hasCastOptions, resolveCastOptions, templateShapeData} from "./variants.mjs";
import {eligiblePlacementTargets} from "./targets.mjs";
import {postPlacementEvasion} from "./evasion.mjs";
import {placementOpposition, postStandaloneOpposition} from "./opposition.mjs";
import {applyCastFlagOverrides} from "./cast-trappings.mjs";

const deleting = new Set(), initializing = new Set(), syncing = new Map();
const initializationDone = new Map();
let expirationPending = false;
let expirationSweep = null;
const attempt = work => Promise.resolve().then(work).catch(error => { console.error(`${MODULE_ID} | Region automation`, error); ui.notifications.error(sbsI18n("swade-better-templates.UI.BetterTemplates_8bc4e0fe45", {p0: (error.message)})); });
export function sourceToken(item, scene, user = game.user) {
  const selected = canvas.scene?.id === scene.id ? canvas.tokens.controlled.find(t => t.document.testUserPermission(user, "OWNER") && (!item.actor || t.actor?.uuid === item.actor.uuid))?.document : null;
  if (selected) return selected;
  const contextual = item.actor?.token;
  if (contextual?.parent?.id === scene.id && contextual.testUserPermission(user, "OWNER")) return contextual;
  return item.actor ? scene.tokens.find(t => t.actor?.uuid === item.actor.uuid && t.testUserPermission(user, "OWNER")) : null;
}
function placementSource(region, item, user) {
  const card = game.messages.get(region.getFlag(MODULE_ID, "chatMessageId"));
  const selected = region.parent.tokens.get(region.getFlag(MODULE_ID, "placement")?.tokenId);
  const activated = matchesActivatedPower(card, user, item, selected?.actor, selected);
  const valid = selected?.testUserPermission(user, "OWNER") && (activated || !item.actor || selected.actor?.uuid === item.actor.uuid);
  const token = valid ? selected : sourceToken(item, region.parent, user);
  return {token, activated, actor: activated ? token?.actor : item.actor ?? token?.actor};
}
export async function placeTemplate(itemOrUuid, shapeKey = null, {castContext, castChoices, chatMessageId, source} = {}) {
  const item = typeof itemOrUuid === "string" ? await fromUuid(itemOrUuid) : itemOrUuid;
  if (!item || !item.testUserPermission(game.user, "LIMITED")) throw new Error(sbsI18n("swade-better-templates.UI.Youcannotaccessthistemplateitem_9288d20464"));
  if (!canvas.ready || !canvas.scene) return ui.notifications.warn(sbsI18n("swade-better-templates.UI.Viewascenebeforeplacinga_106925ef81"));
  const automation = readCastAutomation(item);
  if ((item.getFlag(MODULE_ID, "automation") || hasCastOptions(automation)) && automation.enabled && !game.user.isGM && !game.users.activeGM) return ui.notifications.warn(sbsI18n("swade-better-templates.UI.AnactiveGMisrequiredfor_56efd4a1f6"));
  const shapes = SHAPES.filter(shape => automation.shapes.includes(shape.key));
  if (!shapes.length) return ui.notifications.warn(sbsI18n("swade-better-templates.UI.Chooseatleastoneshapein_f95b7e0f9a"));
  let shape = shapes.find(shape => shape.key === shapeKey);
  if (!shape && shapes.length === 1) shape = shapes[0];
  const chooseCastShape = !shape && hasCastOptions(automation);
  if (chooseCastShape) shape = shapes[0];
  if (!shape) {
    const selected = await foundry.applications.api.DialogV2.wait({classes: ["sbt-library-dialog"], window: {title: automation.label || item.name}, content: `<p>${sbsI18n("swade-better-templates.UI.Chooseatemplateshape_1d39582b17")}</p>`, buttons: shapes.map(s => ({action: s.key, label: s.label})), rejectClose: false});
    shape = shapes.find(s => s.key === selected);
  }
  if (!shape) return;
  const card = chatMessageId && game.messages.get(chatMessageId);
  const activated = matchesActivatedPower(card, game.user, item, source?.actor, source);
  const token = source?.parent === canvas.scene && source.testUserPermission(game.user, "OWNER")
    && (activated || !item.actor || source.actor?.uuid === item.actor.uuid) ? source : null;
  if (card?.flags?.["swade-better-combat"]?.activatedPower && !token) return ui.notifications.warn("View the activated power’s source token before placing its template.");
  const templateFlags = {chatMessageId, ...(token ? {placement: {tokenId: token.id}} : {})};
  if (chatMessageId || token || shape.type === "ring" || chooseCastShape || (castContext || castChoices) && hasCastOptions(automation)
    || game.modules.get("swade-better-setting")?.api?.fantasyTemplateAutomation?.(item)) {
    return canvas.regions.placeRegion({
      name: shape.label, color: game.user.color, levels: [canvas.level.id], visibility: CONST.REGION_VISIBILITY.ALWAYS,
      shapes: [templateShapeData(shape, canvas.grid)],
      flags: {swade: {preset: shape.preset, origin: item.uuid}, [MODULE_ID]: templateFlags}
    }, {chooseCastShape, castContext, castChoices});
  }
  return game.swade.util.createRegionFromPreset(shape.preset, item);
}
function regionAutomation(automation, region, item, actor) {
  const selection = region.getFlag(MODULE_ID, "cast");
  if (!selection || !automation.enabled) return automation;
  const resolved = resolveCastOptions(automation, selection, {item, actor});
  const preset = SHAPES.find(shape => shape.preset === region.getFlag("swade", "preset"));
  if (!resolved.choices.baseShape || resolved.shapeKey !== preset?.key) {
    throw new Error(sbsI18n("swade-better-templates.UI.Theselectedcastoptionsnolonger_e728805a1f"));
  }
  return resolved.automation;
}
export function canAutomateGridRegion(region) {
  return !!(isActiveGM() && region?.documentName === "Region" && !region.pack && region.parent.regions.has(region.id)
    && !region.getFlag(MODULE_ID, "managed") && !automationBehavior(region)
    && region.shapes.some(shape => shape.type === "grid" && !shape.hole && !shape.isEmpty));
}

export async function applyRegionAutomation(region, item, userId = game.user.id, {existingGrid = false} = {}) {
  if (existingGrid && !canAutomateGridRegion(region)) return;
  if (!isActiveGM() || initializing.has(region.uuid) || region.getFlag(MODULE_ID, "managed")?.initialized || automationBehavior(region)) return;
  const saved = readRegionAutomation(item, region.getFlag(MODULE_ID, "cast"));
  if (!saved?.enabled) {
    const messageId = region.getFlag(MODULE_ID, "chatMessageId");
    const user = game.users.get(userId);
    if (!messageId || !user || !item.testUserPermission(user, "LIMITED")) return;
    const {actor, token: placer} = placementSource(region, item, user);
    const areaTokens = placementTokens(region).filter(token => !token.hidden || token.testUserPermission(user, "OWNER"));
    await addPlacementTargetsToMessage(messageId, [], user, item, actor, {areaTokens});
    await postPlacementEvasion({region, item, caster: actor, placer, user, messageId, tokens: areaTokens, behaviors: []});
    return;
  }
  initializing.add(region.uuid);
  let finish;
  initializationDone.set(region.uuid, new Promise(resolve => { finish = resolve; }));
  let restore;
  try {
    const scene = region.parent, user = game.users.get(userId);
    if (!user || !item.testUserPermission(user, "LIMITED")) return;
    const {token: placerToken, actor, activated} = placementSource(region, item, user);
    const messageId = region.getFlag(MODULE_ID, "chatMessageId");
    const message = game.messages.get(messageId);
    const cast = canUsePlacementCard(message, user, item, actor) && message.getFlag("swade-better-powers", "powerCast");
    const trappings = cast?.itemUuid === item.uuid && cast.actorUuid === actor?.uuid ? cast.trappings : undefined;
    applyCastFlagOverrides(saved, trappings?.template);
    const automation = regionAutomation(saved, region, item, actor);
    if (automation.placementRange.enabled) {
      const max = numericFormula(automation.placementRange.max, actor, {min: 0});
      if (!placerToken || placementDistance(region, placerToken) > max
        && !(item.type === "power" && region.getFlag(MODULE_ID, "placement")?.confirmedOutOfRange === true)) {
        throw new Error(sbsI18n("swade-better-templates.UI.Placewithinoftheplacingtoken_bca757627f", {p0: (max)}));
      }
    }
    const removeOnPlacement = automation.expiration.removeOnPlacement;
    if (automation.expiration.enabled && !automation.expiration.currentTurnEnd && !removeOnPlacement) {
      automation.expiration.amount = numericFormula(automation.expiration.amount, actor, {min: 1});
    }
    if (automation.wallRestriction.enabled) {
      automation.wallRestriction.priority = numericFormula(automation.wallRestriction.priority, actor, {min: 0});
    }
    for (const entry of automation.behaviors) {
      if (!entry.enabled) continue;
      if (entry.type === "attachWalls") entry.system.segments = numericFormula(entry.system.segments, actor, {min: 8, max: 128});
      if (entry.type === "addCover" && entry.system.alwaysProvidesCover && String(entry.system.breakCoverWithin ?? "").trim()) {
        entry.system.breakCoverWithin = numericFormula(entry.system.breakCoverWithin, actor, {min: 0});
      }
    }
    const combat = game.combats.find(c => c.started && combatIncludesScene(c, scene.id));
    const schedule = combatExpiry(automation.expiration, combat);
    if (automation.expiration.enabled && automation.expiration.currentTurnEnd && !schedule && !removeOnPlacement) throw new Error(sbsI18n("swade-better-templates.UI.Currentturnexpirationrequiresanactive_b4fe22fa59"));
    const placedAt = game.time.worldTime, seconds = durationSeconds(automation.expiration);
    const managed = {itemUuid: item.uuid, itemName: automation.label || item.name, ownerId: userId, placedAt, durationSeconds: seconds, expiresAt: seconds === null ? null : placedAt + seconds,
      combatExpiration: schedule, durationRounds: seconds === null ? null : Math.ceil(seconds / 6), hiddenFromPlayers: automation.advanced.hideFromPlayers, resolvedAutomation: automation, trackInTracker: !removeOnPlacement};
    managed.activatedPower = activated;
    if (Array.isArray(trappings?.power)) managed.powerTrappings = trappings.power.filter(value => typeof value === "string");
    managed.powerTimerUuid = activated ? null : linkedPowerTimer(item, region);
    const powerTimer = managed.powerTimerUuid && foundry.utils.fromUuidSync(managed.powerTimerUuid);
    managed.powerMaintenance = Number(powerTimer?.getFlag("swade-better-powers", "maintenance") || 0);
    const update = {name: managed.itemName, ...templateAppearance(automation, region.shapes), [`flags.${FLAG_SCOPE}.managed`]: managed};
    if (automation.wallRestriction.enabled) update.restriction = automation.wallRestriction;
    if (automation.advanced.enabled) Object.assign(update, {color: automation.advanced.color, visibility: automation.advanced.visibility, highlightMode: automation.advanced.highlightMode, displayMeasurements: automation.advanced.displayMeasurements});
    if (automation.wallRestriction.enabled && region.levels.size !== 1) update.levels = [placerToken?.level ?? scene.levels.contents[0]?.id].filter(Boolean);
    if (existingGrid) {
      const fields = Object.keys(update).filter(key => !key.startsWith("flags."));
      const original = region.toObject();
      restore = Object.fromEntries([...fields, "attachment"].map(key => [key, original[key]]));
    }
    await region.update(update);
    const behaviors = buildBehaviorData(automation, {itemUuid: item.uuid, placerTokenUuid: placerToken?.uuid ?? "", ownerId: userId, actor});
    if (behaviors.length) await region.createEmbeddedDocuments("RegionBehavior", behaviors);
    await createAttachments(region, automation);
    const inside = messageId || automation.selectTokensOnPlacement !== false
      || automation.behaviors.some(entry => entry.enabled && entry.triggers.includes("onPlace"))
      ? placementTokens(region) : [];
    const eligible = messageId || automation.selectTokensOnPlacement !== false
      ? eligiblePlacementTargets(inside, automation.behaviors, placerToken).filter(token => !token.hidden || token.testUserPermission(user, "OWNER")) : [];
    const selection = {targets:eligible};
    Hooks.callAll("swadeBetterTemplatesFilterPlacementTargets",item,game.messages.get(messageId),selection);
    const affected = eligible.filter(token=>selection.targets.includes(token));
    const selectedPlacementTokens = automation.selectTokensOnPlacement !== false ? affected : [];
    const placementTargetIds = selectedPlacementTokens.map(token => token.id);
    if (automation.selectTokensOnPlacement !== false) {
      await selectPlacementTokens(region, user, placementTargetIds);
    }
    if (messageId && affected.length) await addPlacementTargetsToMessage(messageId, selectedPlacementTokens, user, item, actor, {areaTokens: affected});
    await postPlacementEvasion({region, item, caster: actor, placer: placerToken, user, messageId, tokens: inside, behaviors: automation.behaviors});
    const resolveCast = game.modules.get(EFFECTS_ID)?.api?.castingTraitOpposition;
    let opposedRolls = [];
    if (resolveCast && automation.behaviors.some(entry => entry.enabled && entry.type === "opposedRoll")) {
      const cast = game.messages.get(messageId);
      const sourceId = canUsePlacementCard(cast, user, item, actor) && resolveCast(cast) ? messageId : null;
      opposedRolls = placementOpposition(automation.behaviors, inside, placerToken, sourceId);
    }
    await initializeInsideTokens(region);
    await Promise.all([playPlacementSounds(region, inside, actor, placerToken),
      postStandaloneOpposition(opposedRolls, inside, automation.behaviors, region, actor, placerToken),
      ...inside.map(token => dispatchRegionEvent(region, {name: sbsI18n("swade-better-templates.UI.onPlace_76085f67e6"), data: {token, opposedRolls}}))]);
    if (removeOnPlacement) await deleteManagedRegion(region.uuid, {skipInitialization: true});
    const damageOnPlacement = inside.length && automation.behaviors.some(entry => entry.enabled && entry.type === "rollDamage" && entry.triggers.includes("onPlace"));
    if (automation.selectTokensOnPlacement !== false && (removeOnPlacement || damageOnPlacement)) {
      // Teardown can clear targets and damage dialogs select their own targets.
      await selectPlacementTokens(region, user, placementTargetIds);
    }
    if (removeOnPlacement) return;
    if (automation.attachable && !region._source.attachment?.token) {
      const recipient = user.active ? user : game.user;
      const request = {regionUuid: region.uuid};
      const tokenId = recipient.id === game.user.id ? await chooseAttachment(request, {user: game.user})
        : await recipient.query(`${MODULE_ID}.attach`, request, {timeout: 120000}).catch(error => {
          console.warn(`${MODULE_ID} | Attachment picker unavailable`, error);
          return null;
        });
      const target = scene.tokens.get(tokenId);
      if (target && attachmentCandidate(region, target, user)) await region.update({"attachment.token": target.id});
    }
    await region.setFlag(MODULE_ID, "managed.initialized", true);
    Hooks.callAll(`${MODULE_ID}.regionReady`, region);
  } catch (error) {
    if (!region.parent.regions.has(region.id)) return;
    if (!existingGrid) await deleteManagedRegion(region.uuid, {skipInitialization: true}).catch(() => {});
    else if (restore) {
      try {
        await cleanupRegionEffects(region);
        await stopRegionSounds(region);
        await cleanupAttachments(region);
        const behaviour = automationBehavior(region);
        if (behaviour) await behaviour.delete();
        await region.update({...restore, [`flags.${MODULE_ID}.-=managed`]: null});
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], error.message);
      }
    }
    throw error;
  } finally { initializing.delete(region.uuid); initializationDone.delete(region.uuid); finish(); }
}
const attachmentTypes = {attachLight: ["AmbientLight", "lights"], attachSound: ["AmbientSound", "audio"],
  attachTile: ["Tile", "tiles"], attachWalls: ["Wall", "walls"]};
const attachmentDocuments = Object.values(attachmentTypes).map(([document]) => document);
const attachmentType = entry => attachmentTypes[entry.type];
async function createAttachments(primary, automation) {
  const scene = primary.parent;
  const children = [];
  const owners = new Map();
  for (const entry of automation.behaviors.filter(b => b.enabled && attachmentType(b))) {
    const [documentName, category] = attachmentType(entry);
    let owner = primary;
    if (automation.separateRegions.enabled && automation.separateRegions[category]) {
      if (owners.has(category)) owner = owners.get(category);
      else {
        [owner] = await scene.createEmbeddedDocuments("Region", [{name: `${primary.name} · ${category}`, shapes: primary.shapes.map(s => s.toObject()), levels: [...primary.levels], elevation: clone(primary._source.elevation), color: primary.color, highlightMode: primary.highlightMode, visibility: CONST.REGION_VISIBILITY.GAMEMASTER, flags: {[MODULE_ID]: {managed: {trackInTracker: false, primaryRegionUuid: primary.uuid, itemName: primary.name, hiddenFromPlayers: automation.advanced.hideFromPlayers}}}}]);
        owners.set(category, owner); children.push(owner.uuid);
      }
    }
    const data = attachmentSources(primary, owner, entry);
    if (data.length) await scene.createEmbeddedDocuments(documentName, data);
  }
  if (children.length) await primary.update({[`flags.${MODULE_ID}.managed.contiguousGroupRegionUuids`]: [primary.uuid, ...children]});
}
function attachmentData(region, entry) {
  const b = regionBounds(region), center = regionCenter(region), s = entry.system;
  if (entry.type === "attachLight") return fittedLights(region, s.light).map(light => ({...clone(s.light), ...light}));
  if (entry.type === "attachSound") return s.sound.path ? [{...clone(s.sound), ...center}] : [];
  if (entry.type === "attachTile") return s.tile.texture?.src ? [{...clone(s.tile), ...b, texture: {...s.tile.texture, anchorX: 0, anchorY: 0}}] : [];
  if (entry.type === "attachWalls") {
    const data = [];
    for (const points of regionOutline(region, Math.max(8, Math.min(128, Number(s.segments) || 32)))) for (let i = 0; i < points.length; i += 2) {
      const j = (i + 2) % points.length;
      data.push({...clone(s.wall), c: [points[i], points[i + 1], points[j], points[j + 1]]});
    }
    return data;
  }
  return [];
}
function attachmentSources(primary, owner, entry) {
  const geometry = entry.type === "attachLight" && primary.restriction.enabled ? primary : owner;
  return attachmentData(geometry, entry).map(doc => ({
    ...doc,
    flags: {...doc.flags, [MODULE_ID]: {...doc.flags?.[MODULE_ID], attachedRegionUuid: owner.uuid, primaryRegionUuid: primary.uuid, behaviorId: entry.id}},
    ...(entry.type === "attachWalls" ? {} : {levels: [...owner.levels]})
  }));
}
export async function syncAttachments(region) {
  const managed = region.getFlag(MODULE_ID, "managed");
  if (!managed || deleting.has(region.uuid) || initializing.has(region.uuid) || !region.parent.regions.has(region.id)) return;
  const primary = managed.primaryRegionUuid ? await fromUuid(managed.primaryRegionUuid) : region;
  if (!primary || deleting.has(primary.uuid)) return;
  const automation = primary?.getFlag(MODULE_ID, "managed")?.resolvedAutomation ?? runtimeAutomation(primary);
  if (!automation) return;
  if (region.uuid === primary.uuid) for (const uuid of managed.contiguousGroupRegionUuids ?? []) {
    if (uuid === primary.uuid) continue;
    const child = await fromUuid(uuid).catch(() => null);
    if (child) await child.update({shapes: region.shapes.map(s => s.toObject()), levels: [...region.levels], elevation: clone(region._source.elevation)});
  }
  for (const entry of automation.behaviors.filter(b => attachmentType(b) && b.enabled)) {
    const [name] = attachmentType(entry);
    const documents = region.parent.getEmbeddedCollection(name).filter(doc => doc.getFlag(MODULE_ID, "attachedRegionUuid") === region.uuid && doc.getFlag(MODULE_ID, "behaviorId") === entry.id);
    if (!documents.length) continue;
    const data = attachmentSources(primary, region, entry);
    if (data.length === documents.length) await region.parent.updateEmbeddedDocuments(name, documents.map((doc, index) => ({_id: doc.id, ...data[index]})));
    else {
      await region.parent.deleteEmbeddedDocuments(name, documents.map(d => d.id));
      if (data.length) await region.parent.createEmbeddedDocuments(name, data);
    }
  }
}
function queueAttachmentSync(region) {
  const pending = syncing.get(region.uuid);
  if (pending) { pending.dirty = true; return; }
  const state = {dirty: true};
  syncing.set(region.uuid, state);
  state.done = Promise.resolve().then(async () => {
    while (state.dirty) {
      state.dirty = false;
      await syncAttachments(region);
    }
  }).catch(error => console.error(`${MODULE_ID} | Attachment sync`, error))
    .finally(() => syncing.delete(region.uuid));
}

async function cleanupAttachments(region) {
  const scene = region.parent;
  // A failed placement can leave children created before the group flag was saved.
  const savedGroup = region.getFlag(MODULE_ID, "managed.contiguousGroupRegionUuids");
  const children = savedGroup?.length
    ? savedGroup.filter(uuid => uuid !== region.uuid).map(uuid => scene.regions.get(uuid.split(".").at(-1))).filter(Boolean)
    : scene.regions.filter(child => child.getFlag(MODULE_ID, "managed.primaryRegionUuid") === region.uuid);
  await Promise.all([region, ...children].map(doc => syncing.get(doc.uuid)?.done));
  await Promise.all(attachmentDocuments.map(async name => {
    const ids = scene.getEmbeddedCollection(name).filter(doc => doc.getFlag(MODULE_ID, "primaryRegionUuid") === region.uuid
      || doc.getFlag(MODULE_ID, "attachedRegionUuid") === region.uuid).map(doc => doc.id);
    if (ids.length) await scene.deleteEmbeddedDocuments(name, ids);
  }));
  if (children.length) await scene.deleteEmbeddedDocuments("Region", children.map(child => child.id));
}
export async function deleteManagedRegion(uuid, {skipInitialization = false} = {}) {
  if (!game.user.isGM) return;
  if (!skipInitialization && initializationDone.has(uuid)) await initializationDone.get(uuid);
  const region = await fromUuid(uuid).catch(() => null);
  if (!region || deleting.has(uuid)) return;
  const managed = region.getFlag(MODULE_ID, "managed");
  if (managed?.primaryRegionUuid) return deleteManagedRegion(managed.primaryRegionUuid);
  deleting.add(uuid);
  try {
    await cleanupRegionEffects(region); await stopRegionSounds(region);
    await cleanupAttachments(region);
    if (region.parent.regions.has(region.id)) await region.delete();
  } finally { deleting.delete(uuid); }
}
async function deletedRegionCleanup(region) {
  if (!isActiveGM() || deleting.has(region.uuid) || !region.getFlag(MODULE_ID, "managed")) return;
  if (initializationDone.has(region.uuid)) await initializationDone.get(region.uuid);
  const managed = region.getFlag(MODULE_ID, "managed");
  if (managed.primaryRegionUuid) return deleteManagedRegion(managed.primaryRegionUuid);
  deleting.add(region.uuid);
  try {
    await cleanupRegionEffects(region); await stopRegionSounds(region);
    await cleanupAttachments(region);
  } finally { deleting.delete(region.uuid); }
}
let timedRegions;

function trackExpiration(region) {
  if (!timedRegions) return;
  const flag = region.getFlag(MODULE_ID, "managed");
  if (flag && flag.trackInTracker !== false && (flag.combatExpiration || flag.expiresAt != null)) {
    timedRegions.set(region.uuid, region);
  } else timedRegions.delete(region.uuid);
}

function expirationRegions() {
  if (!timedRegions) {
    timedRegions = new Map();
    for (const scene of game.scenes) for (const region of scene.regions) trackExpiration(region);
  }
  return timedRegions.values();
}

export function sweepExpiration() {
  if (!isActiveGM()) return;
  expirationPending = true;
  expirationSweep ??= new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
    while (expirationPending && isActiveGM()) {
      expirationPending = false;
      await expireRegions();
    }
  }).finally(() => { expirationSweep = null; });
  return expirationSweep;
}

async function expireRegions() {
  for (const [scene, regions] of Map.groupBy(expirationRegions(), region => region.parent)) {
    const updates = [];
    for (const region of regions) {
      if (!scene.regions.has(region.id)) continue;
      const flag = region.getFlag(MODULE_ID, "managed");
      if (!flag || flag.trackInTracker === false || initializing.has(region.uuid)) continue;
      const schedule = flag.combatExpiration;
      const combat = schedule && game.combats.get(schedule.combatId);
      const timedInCombat = combat?.started;
      const expired = timedInCombat
        ? combatHasExpired(schedule, combat)
        : flag.expiresAt != null && game.time.worldTime >= flag.expiresAt;
      if (expired && !hasActivePowerTimer(flag)) {
        await deleteManagedRegion(region.uuid);
        continue;
      }
      if (!timedInCombat) continue;
      const remaining = Math.max(0, schedule.round - combat.round);
      if (remaining !== schedule.remainingRounds) updates.push({region, schedule, remaining});
    }
    const validUpdates = updates.filter(({region, schedule}) => scene.regions.has(region.id)
      && region.getFlag(MODULE_ID, "managed.combatExpiration") === schedule);
    if (validUpdates.length) {
      await scene.updateEmbeddedDocuments("Region", validUpdates.map(({region, remaining}) => ({
        _id: region.id, [`flags.${MODULE_ID}.managed.combatExpiration.remainingRounds`]: remaining
      })));
    }
  }
}
async function chooseAttachment(data, {user}) {
  if (!user.isGM) return null;
  const region = await fromUuid(data.regionUuid);
  if (!region) return null;
  const candidates = region.parent.tokens.filter(token => attachmentCandidate(region, token, game.user));
  return foundry.applications.api.DialogV2.prompt({classes: ["sbt-library-dialog"], window: {title: sbsI18n("swade-better-templates.UI.Attachtemplatetotoken_e1b9cff0c8")}, content: `<p>${sbsI18n("swade-better-templates.UI.Selectatokenfortofollow_57f6301fba", {p0: (E(region.name))})}</p><select name="tokenId"><option value="">${sbsI18n("swade-better-templates.UI.None_dc937b5989")}</option>${candidates.map(t => `<option value="${t.id}">${E(t.name)}</option>`).join("")}</select>`, ok: {label: sbsI18n("swade-better-templates.UI.Attach_d406ade295"), callback: (_event, button) => button.form.elements.tokenId.value}, rejectClose: false});
}
export async function migrateTokenAttachment(region) {
  const attachedTokenId = region.getFlag(MODULE_ID, "managed.attachedTokenId");
  if (!attachedTokenId) return;
  await region.update({"attachment.token": region.parent.tokens.has(attachedTokenId) ? attachedTokenId : null,
    [`flags.${MODULE_ID}.managed.-=attachedTokenId`]: null});
}
export function registerRegionHooks() {
  registerPowerMaintenance({isActiveGM, deleteRegion: deleteManagedRegion});
  Hooks.once("setup", () => { registerPlacementPreview(sourceToken); registerSmallBlastContainment(); });
  CONFIG.queries[`${MODULE_ID}.attach`] = chooseAttachment;
  Hooks.on("preCreateRegion", (region, _data, _options, userId) => {
    if (region.getFlag(MODULE_ID, "scratch")) return;
    const origin = region.getFlag("swade", "origin");
    if (!origin && !region.getFlag("swade", "preset")) return;
    const item = origin ? foundry.utils.fromUuidSync(origin) : null;
    let automation, token, actor;
    try {
      const saved = item && readRegionAutomation(item, region.getFlag(MODULE_ID, "cast"));
      if (saved?.enabled) ({token, actor} = placementSource(region, item, game.user));
      automation = saved ? regionAutomation(saved, region, item, actor) : null;
    }
    catch (error) { ui.notifications.warn(error.message); return false; }
    region.updateSource(templateAppearance(automation, region.shapes));
    if (!automation?.enabled) return;
    const shape = SHAPES.find(s => s.preset === region.getFlag("swade", "preset"));
    if (shape && !automation.shapes.includes(shape.key) && !region.getFlag(MODULE_ID, "cast")) { ui.notifications.warn(sbsI18n("swade-better-templates.UI.Thisshapeisnotenabledin_13aa2fc8f8")); return false; }
    if (automation.placementRange.enabled) {
      try {
        const max = numericFormula(automation.placementRange.max, actor, {min: 0});
        if (!token || placementDistance(region, token) > max
          && !(item.type === "power" && region.getFlag(MODULE_ID, "placement")?.confirmedOutOfRange === true)) {
          ui.notifications.warn(sbsI18n("swade-better-templates.UI.Placewithinoftheplacingtoken_bca757627f", {p0: (max)}));
          return false;
        }
      } catch (error) { ui.notifications.warn(error.message); return false; }
    }
    region.updateSource({[`flags.${MODULE_ID}.placement.tokenId`]: token?.id ?? null, [`flags.${MODULE_ID}.placement.userId`]: userId});
  });
  Hooks.on("createRegion", (region, _options, userId) => {
    trackExpiration(region);
    const origin = region.getFlag("swade", "origin");
    if (!origin || !isActiveGM() || region.getFlag(MODULE_ID, "scratch")) return;
    attempt(async () => { const item = await fromUuid(origin); if (item) await applyRegionAutomation(region, item, userId); });
  });
  Hooks.on("updateRegion", (region, changes) => {
    if (changes.flags || Object.keys(changes).some(key => key.startsWith("flags."))) trackExpiration(region);
    if (!isActiveGM() || !(changes.shapes || changes.levels || changes.elevation || changes.restriction)) return;
    const managed = region.getFlag(MODULE_ID, "managed");
    if (!managed || !(managed.primaryRegionUuid || managed.contiguousGroupRegionUuids?.length
      || (managed.resolvedAutomation ?? runtimeAutomation(region))?.behaviors.some(entry => entry.enabled && attachmentType(entry)))) return;
    queueAttachmentSync(region);
  });
  Hooks.on("deleteRegion", region => {
    timedRegions?.delete(region.uuid);
    attempt(() => deletedRegionCleanup(region));
  });
  Hooks.on("createScene", scene => { for (const region of scene.regions) trackExpiration(region); });
  Hooks.on("updateScene", (_scene, changes) => { if (Object.hasOwn(changes, "regions")) timedRegions = undefined; });
  Hooks.on("deleteScene", scene => {
    for (const region of scene.regions) timedRegions?.delete(region.uuid);
    if (!isActiveGM()) return;
    attempt(async () => { for (const region of scene.regions) if (region.getFlag(MODULE_ID, "managed")) { await cleanupRegionEffects(region); await stopRegionSounds(region); } });
  });
  Hooks.on("deleteToken", token => { if (isActiveGM()) attempt(async () => { for (const region of token.parent.regions.filter(r => r.getFlag(MODULE_ID, "managed") && r._source.attachment?.token === token.id)) await deleteManagedRegion(region.uuid); }); });
  Hooks.on("updateWorldTime", () => attempt(() => sweepExpiration()));
  Hooks.on("updateCombat", () => attempt(() => sweepExpiration()));
  Hooks.on("deleteCombat", combat => { if (isActiveGM()) attempt(async () => { for (const scene of game.scenes) for (const region of scene.regions) { const flag = region.getFlag(MODULE_ID, "managed"); if (flag?.combatExpiration?.combatId !== combat.id) continue; if (flag.combatExpiration.currentTurnEnd) await deleteManagedRegion(region.uuid); else await region.update({[`flags.${MODULE_ID}.managed.combatExpiration`]: null, [`flags.${MODULE_ID}.managed.expiresAt`]: game.time.worldTime + flag.combatExpiration.remainingRounds * 6}); } }); });
}
