import {EFFECTS_ID, MODULE_ID, escapeHTML as E, normalizeName, splitList} from "./data.mjs";
import {canUsePlacementCard} from "./chat-targets.mjs";
import {numericFormula} from "./formulas.mjs";
import {effectsAPI} from "./integrations.mjs";
import {t} from "./i18n.mjs";
import {targetMatches} from "./targets.mjs";

const label = (key, data) => t(`swade-better-templates.Evasion.${key}`, data);
const rollTargetNumber = 4;
const overlaySelector = ".sbt-evasion-overlay";
const pending = new Set();
const saving = new Map();
const menus = new WeakMap();
const resultQuery = `${MODULE_ID}.evasionResult`;

export function evasionTargets(tokens, behaviors, placer) {
  const entries = behaviors.filter(behavior => behavior.enabled && behavior.type === "evasion");
  const targets = new Map();
  for (const token of tokens) {
    const actor = token.actor;
    if (!actor || targets.has(actor.uuid)) continue;
    const entry = entries.find(entry => targetMatches(entry, token, placer, actor));
    if (entry) targets.set(actor.uuid, {token, entry});
  }
  return [...targets.values()];
}

export async function postPlacementEvasion({region, item, caster, placer, user, messageId, tokens, behaviors}) {
  if (!behaviors.some(entry => entry.enabled && entry.type === "evasion")) return;
  const targets = evasionTargets(tokens, behaviors, placer);
  if (!targets.length) return;
  const source = game.messages.get(messageId);
  const api = effectsAPI();
  const castFlags = canUsePlacementCard(source, user, item, caster) ? source.getFlag(EFFECTS_ID, "context")?.item : [];
  const powerFlags = api?.getFlags(item) ?? splitList(item.getFlag(EFFECTS_ID, "tags"));
  const requests = await Promise.all(targets.map(async ({token, entry}) => {
    const {modifier, note, flags} = entry.system;
    let trait = entry.system.trait.trim() || "agility";
    if (trait.includes(".")) trait = (await fromUuid(trait).catch(() => null))?.name ?? trait;
    return {tokenUuid: token.uuid, actorUuid: token.actor.uuid, trait, note,
      modifier: numericFormula(modifier, caster ?? token.actor), flags: splitList(["evasion", ...powerFlags, ...splitList(castFlags), ...splitList(flags)])};
  }));
  const notify = new Set();
  const players = game.users.filter(user => !user.isGM);
  for (const {token} of targets) {
    const owners = players.filter(user => token.actor.testUserPermission(user, "OWNER"));
    for (const user of owners) if (user.active) notify.add(user.id);
    if (!owners.some(user => user.active)) notify.add(game.user.id);
  }
  const content = `<section class="sbt-evasion-card"><header class="card-header"><h3>${E(label("Title", {name: region.name}))}</h3></header><p>${E(label("Description"))}</p></section>`;
  return ChatMessage.create({content, speaker: ChatMessage.getSpeaker({actor: caster, token: placer}),
    flags: {[MODULE_ID]: {evasion: {requests, notify: [...notify]}}}}, {messageMode: "public", notify: false});
}

function playEvasionNotice() {
  if (document.querySelector(overlaySelector)) return;
  const text = label("Notice");
  const overlay = document.createElement("div");
  overlay.className = "sbt-evasion-overlay";
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-label", text);
  const word = document.createElement("span");
  word.className = "sbt-evasion-word";
  const letters = Array.from(text);
  for (const [index, letter] of letters.entries()) {
    const span = document.createElement("span");
    span.textContent = letter;
    span.style.animationDelay = `${index * 107}ms`;
    span.setAttribute("aria-hidden", "true");
    word.append(span);
  }
  const duration = 2060 + Math.max(0, letters.length - 1) * 107;
  overlay.style.animationDuration = `${duration}ms`;
  overlay.append(word);
  const timer = setTimeout(() => overlay.remove(), duration + 300);
  overlay.addEventListener("animationend", event => {
    if (event.target !== overlay) return;
    clearTimeout(timer);
    overlay.remove();
  });
  document.body.append(overlay);
  void foundry.audio.AudioHelper.play({src: `modules/${MODULE_ID}/assets/evasion-whoosh.mp3`, volume: 0.55}, false)
    .catch(error => console.warn(`${MODULE_ID} | Evasion sound`, error));
}

function canReadRequest(message) {
  return message?.author?.isGM && message.visible && message.isContentVisible && game.messages.get(message.id) === message;
}

function boundToken(request) {
  const token = foundry.utils.fromUuidSync(request.tokenUuid);
  return token?.actor?.uuid === request.actorUuid ? token : null;
}

function traitFor(actor, configured) {
  const matches = name => normalizeName(name) === normalizeName(configured);
  const attribute = Object.entries(CONFIG.SWADE.attributes).find(([key, data]) => matches(key) || matches(game.i18n.localize(data.long)))?.[0];
  if (attribute) return {attribute, name: game.i18n.localize(CONFIG.SWADE.attributes[attribute].long)};
  const skill = actor.items.find(item => item.type === "skill" && (matches(item.name) || matches(item.system.swid)));
  return {skill, name: skill?.name ?? configured};
}

function requestData(message) {
  return message.getFlag(MODULE_ID, "evasion") ?? message.getFlag(MODULE_ID, "evade");
}

function rollDetails(roll, trait) {
  return {total: roll.total, criticalFailure: !!roll.isCritfail, trait,
    dice: roll.dice.map(die => `d${die.faces}: ${die.results.filter(result => result.active !== false).map(result => result.result).join(" + ")}`).join("; "),
    modifiers: (roll.modifiers ?? []).filter(mod => !mod.ignore).map(mod => ({label: game.i18n.localize(mod.label), value: String(mod.value)}))};
}

function savedResult(message, token, trait) {
  const record = message.getFlag(MODULE_ID, `evasionResults.${token.id}`);
  if (record || !message.getFlag(MODULE_ID, "evade")) return record;
  // Existing cards and their old standalone rolls remain readable.
  const legacy = game.messages.contents.findLast(candidate => {
    const result = candidate.getFlag(MODULE_ID, "evadeResult");
    return result?.messageId === message.id && result.tokenUuid === token.uuid && candidate.significantRoll && candidate.isContentVisible;
  });
  return legacy && {...rollDetails(legacy.significantRoll, trait), id: legacy.id};
}

async function saveResult({messageId, tokenUuid, previousId, result, payBenny}, {user}) {
  const message = game.messages.get(messageId);
  const request = message && requestData(message)?.requests.find(request => request.tokenUuid === tokenUuid);
  const token = request && boundToken(request);
  if (!game.user.isGM || !user || !canReadRequest(message) || !token?.actor?.testUserPermission(user, "OWNER")
    || !user.isGM && message.whisper.length && !message.whisper.includes(user.id)
    || !Number.isFinite(result?.total) || typeof result.trait !== "string" || typeof result.dice !== "string"
    || !Array.isArray(result.modifiers) || result.modifiers.some(mod => typeof mod?.label !== "string" || typeof mod?.value !== "string")) {
    throw new Error(label("Unavailable"));
  }
  const actor = token.actor;
  const task = (saving.get(actor.uuid) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const previous = savedResult(message, token, result.trait);
    if ((previous?.id ?? null) !== previousId) throw new Error(label("ResultUpdated"));
    if (payBenny && previous) {
      if (actor.bennies < 1) throw new Error(label("NoBennies"));
      await actor.update({"system.bennies.value": actor.bennies - 1});
      if (game.settings.get("swade", "hardChoices")) {
        game.swade.sockets.giveBenny(game.users.filter(user => user.isGM && user.active).map(user => user.id));
      }
      Hooks.callAll("swadeSpendBenny", actor);
    }
    await message.setFlag(MODULE_ID, `evasionResults.${token.id}`, {
      id: foundry.utils.randomID(), total: result.total, criticalFailure: !!result.criticalFailure,
      trait: result.trait.slice(0, 200), dice: result.dice.slice(0, 4000),
      modifiers: result.modifiers.slice(0, 100).map(mod => ({label: mod.label.slice(0, 200), value: mod.value.slice(0, 200)})),
      previous: previous ? [previous.total, ...(previous.previous ?? [])].slice(0, 10) : []
    });
  });
  saving.set(actor.uuid, task);
  try { await task; } finally { if (saving.get(actor.uuid) === task) saving.delete(actor.uuid); }
}

async function rollEvasion(message, request, token, previous, payBenny) {
  const actor = token.actor;
  if (!canReadRequest(message) || !actor.isOwner) return;
  const gm = game.users.activeGM;
  if (!gm && !game.user.isGM) throw new Error(label("NeedsGM"));
  const {attribute, skill, name} = traitFor(actor, request.trait);
  const title = label("RollTitle", {name, tn: rollTargetNumber});
  const options = {sbsResistance: true, effectFlags: splitList(request.flags.map(flag => flag === "evade" ? "evasion" : flag)),
    title, flavour: E(title), sbtEvasion: true,
    sbeRequest: {messageUuid: message.uuid, tokenUuid: token.uuid, name, targetNumber: rollTargetNumber,
      description: request.note, application: true},
    additionalMods: request.modifier ? [{label: label("Action"), value: request.modifier}] : []};
  let roll;
  if (attribute) roll = await actor.rollAttribute(attribute, options);
  else if (skill) roll = await actor.rollSkill(skill.id, options);
  else {
    const temporary = new CONFIG.Item.documentClass({name, type: "skill", system: {swid: "unskilled-attempt",
      attribute: "agility", die: {sides: 4, modifier: 0}, "wild-die": {sides: 6}}});
    options.effectFlags.push("untrained");
    options.additionalMods.push({label: game.i18n.localize("SWADE.Unskilled"), value: -2});
    roll = await actor.rollSkill(null, options, temporary);
  }
  if (!roll) return;
  const payload = {messageId: message.id, tokenUuid: token.uuid, previousId: previous?.id ?? null,
    result: rollDetails(roll, name), payBenny};
  if (gm && gm.id !== game.user.id) await gm.query(resultQuery, payload);
  else await saveResult(payload, {user: game.user});
}

async function rerollChoice(token) {
  const count = () => Math.max(0, token.actor.bennies ?? 0);
  let dialog;
  const refresh = () => {
    const button = dialog?.element.querySelector('[data-action="benny"]');
    if (button) button.disabled = count() < 1;
    const value = dialog?.element.querySelector("[data-benny-count]");
    if (value) value.textContent = count();
  };
  const hook = Hooks.on("updateActor", refresh);
  try {
    return await foundry.applications.api.DialogV2.wait({window: {title: label("Reroll", {name: token.name})},
      classes: ["sbe-app", "sbe-target-reroll"], rejectClose: false,
      render: (_event, app) => { dialog = app; refresh(); },
      content: `<p>${E(label("Bennies"))} <strong data-benny-count>${count()}</strong></p>`,
      buttons: [{action: "free", label: game.i18n.localize("SWADE.Free")}, {action: "benny", label: game.i18n.localize("SWADE.Benny"),
        disabled: count() < 1, callback: () => count() > 0 ? "benny" : null}]});
  } finally { Hooks.off("updateActor", hook); }
}

function setResultTooltip(control, box, result) {
  const success = !result.criticalFailure && result.total >= rollTargetNumber;
  const raises = success ? Math.floor((result.total - rollTargetNumber) / 4) : 0;
  box.dataset.rollOutcome = success ? raises ? "raise" : "success" : "failure";
  const badge = document.createElement("span");
  badge.className = "sbe-target-result";
  badge.textContent = result.total;
  control.append(badge);
  const tooltip = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = label("RollTitle", {name: result.trait, tn: rollTargetNumber});
  tooltip.append(title);
  const outcome = success ? label(raises > 1 ? "Raises" : raises === 1 ? "OneRaise" : "Success", {raises})
    : label(result.criticalFailure ? "CriticalFailure" : "Failure");
  for (const text of [label("Result", {total: result.total, outcome}), result.dice,
    result.modifiers.map(mod => `${mod.label}: ${mod.value}`).join("\n"),
    result.previous?.length ? label("Previous", {rolls: result.previous.join(", ")}) : ""]) {
    if (!text) continue;
    const section = document.createElement("div");
    section.textContent = text;
    tooltip.append(document.createElement("hr"), section);
  }
  delete control.dataset.tooltipText;
  control.dataset.tooltipHtml = tooltip.outerHTML;
  control.dataset.tooltipClass = "sbe-resistance-tooltip";
}

function evasionControl(message, request, token) {
  const name = traitFor(token.actor, request.trait).name;
  const previous = savedResult(message, token, name);
  const disabled = !token.actor.isOwner;
  const box = document.createElement("span");
  box.className = "sbe-target-roll-box";
  const control = document.createElement("a");
  control.dataset.action = "evasion";
  control.tabIndex = disabled ? -1 : 0;
  control.setAttribute("role", "button");
  control.setAttribute("aria-label", label("For", {name: token.name}));
  control.setAttribute("aria-disabled", String(disabled));
  control.dataset.tooltipText = `${name} ${request.modifier > 0 ? "+" : ""}${request.modifier} · TN ${rollTargetNumber}`;
  control.innerHTML = '<i class="fa-solid fa-person-running" inert></i>';
  box.append(control);
  if (previous) setResultTooltip(control, box, previous);

  const key = `${message.id}:${token.uuid}`;
  const run = async (choice = null) => {
    if (disabled || pending.has(key)) return;
    pending.add(key);
    control.dataset.busy = "true";
    try {
      if (!choice) choice = previous ? await rerollChoice(token) : "free";
      if (choice) await rollEvasion(message, request, token, previous, choice === "benny");
    } catch (error) { ui.notifications.error(error.message, {console: true}); }
    finally { pending.delete(key); delete control.dataset.busy; }
  };
  const click = event => { event.preventDefault(); event.stopPropagation(); void run(); };
  control.addEventListener("click", click);
  control.addEventListener("keydown", event => { if (["Enter", " "].includes(event.key)) click(event); });
  control.addEventListener("contextmenu", event => {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || pending.has(key)) return;
    let menu = menus.get(control);
    if (!menu) {
      const entries = [{label: previous ? label("RerollFree") : label("Action"), icon: "fa-solid fa-dice", onClick: () => run("free")}];
      if (previous) entries.push({label: label("RerollBenny"), icon: "fa-solid fa-coins",
        condition: () => token.actor.bennies > 0, onClick: () => run("benny")});
      menu = new foundry.applications.ux.ContextMenu(control, null, entries,
        {eventName: "sbtEvasionMenu", jQuery: false, fixed: true});
      menus.set(control, menu);
    }
    void menu.render(control, {event});
  });
  return box;
}

function renderEvasionRows(message, card) {
  const data = requestData(message);
  if (!data || !canReadRequest(message)) return;
  const list = document.createElement("section");
  list.className = "sbe-target-responses sbt-evasion-targets";
  for (const request of data.requests) {
    const token = boundToken(request);
    if (!token || token.hidden && !game.user.isGM && !token.actor.isOwner) continue;
    const row = document.createElement("div");
    row.className = "sbe-target-row";
    row.dataset.tokenUuid = token.uuid;
    const image = document.createElement("img");
    image.src = token.texture.src;
    image.className = "sbe-target-portrait";
    image.alt = "";
    const name = document.createElement("span");
    name.className = "sbe-target-name";
    name.textContent = token.name;
    const controls = document.createElement("span");
    controls.className = "sbe-target-controls";
    controls.append(evasionControl(message, request, token));
    row.append(image, name, controls);
    if (request.note.trim()) {
      const note = document.createElement("p");
      note.className = "sbt-evasion-note";
      note.textContent = request.note;
      row.append(note);
    }
    list.append(row);
  }
  card.querySelector(".sbt-evasion-targets")?.remove();
  card.append(list);
}

export function registerEvasionHooks() {
  CONFIG.queries[resultQuery] = saveResult;
  const markRoll = (_actor, _trait, roll, _modifiers, options) => {
    if (!options?.sbtEvasion || !roll.terms[0]) return;
    roll.targetNumber = rollTargetNumber;
    // SWADE reconstructs the submitted roll from its terms.
    roll.terms[0].options.sbtEvasion = true;
  };
  Hooks.on("swadePreRollAttribute", markRoll);
  Hooks.on("swadePreRollSkill", markRoll);
  Hooks.once("ready", () => {
    const prototype = CONFIG.Dice.SwadeRoll.prototype;
    const original = prototype.toMessage;
    prototype.toMessage = function (...args) {
      if (this.terms[0]?.options.sbtEvasion) return Promise.resolve(null);
      return original.apply(this, args);
    };
  });
  Hooks.on("renderApplicationV2", (app, html) => {
    if (!app.ctx?.roll?.terms[0]?.options.sbtEvasion) return;
    const mode = html.querySelector("#messageMode");
    if (mode) { mode.value = "public"; mode.closest(".form-group").hidden = true; }
  });
  Hooks.on("createChatMessage", message => {
    if (canReadRequest(message) && message.getFlag(MODULE_ID, "evasion")?.notify.includes(game.user.id)) playEvasionNotice();
  });
  Hooks.on("renderChatMessageHTML", (message, html) => {
    const card = html.querySelector(".sbt-evasion-card, .sbt-evade-card");
    if (!card || !requestData(message)) return;
    if (card.classList.contains("sbt-evade-card")) {
      card.className = "sbt-evasion-card";
      const title = card.querySelector("h3");
      if (title) title.textContent = title.textContent.replace(/^Evade\b/i, label("Action"));
      const description = card.querySelector("p");
      if (description) description.textContent = label("Description");
    }
    html.classList.add("sbs-chat-card");
    renderEvasionRows(message, card);
  });
}
