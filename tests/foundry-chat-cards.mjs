// Run only against the disposable templates-qa world, with Better Setting and HUD enabled.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const browser = await chromium.launch({headless: true, executablePath: process.env.PLAYWRIGHT_EXECUTABLE,
  args: ["--enable-unsafe-swiftshader"]});
const page = await browser.newPage({viewport: {width: 1440, height: 1100}});
const errors = [];
page.on("pageerror", error => errors.push(error.stack));
try {
  await page.goto(process.env.FOUNDRY_QA_URL ?? "http://localhost:30001");
  await page.locator('select[name="userId"]').selectOption({label: "Gamemaster"});
  await page.getByRole("button", {name: "Join Game Session", exact: true}).click();
  await page.waitForFunction(() => globalThis.game?.ready);
  assert.equal(await page.evaluate(() => game.world.id), "templates-qa");
  await page.evaluate(() => { ui.sidebar.expand(); ui.sidebar.activateTab("chat"); });
  await page.evaluate(async () => {
    for (const id of ["swade-better-templates", "swade-better-setting", "swade-hud"]) {
      if (!game.modules.get(id)?.active) throw new Error(`Enable ${id} in the QA world`);
    }
    const api = game.modules.get("swade-better-templates").api;
    const prefix = `Chat Templates QA ${Date.now()}`;
    const qa = globalThis.chatTemplatesQA = {api, prefix, messages: [], placements: []};
    qa.scene = await Scene.create({name: prefix, width: 1200, height: 1000, padding: 0, grid: {size: 100, distance: 1}});
    await qa.scene.activate(); await qa.scene.view();
    qa.actor = await Actor.create({name: prefix, type: "character"});
    const automation = {...api.defaultAutomation(), shapes: ["small", "medium", "smallRing"]};
    const items = await qa.actor.createEmbeddedDocuments("Item", [
      {name: `${prefix} Gear`, type: "gear", flags: {"swade-better-templates": {automation}}},
      {name: `${prefix} Power`, type: "power", system: {templates: {medium: true, large: true}}},
      {name: `${prefix} Weapon`, type: "weapon", system: {damage: "2d6", actions: {trait: "Fighting"}},
        flags: {"swade-better-templates": {automation: {...automation, shapes: ["small"]}}}},
      {name: `${prefix} Unedited gear`, type: "gear", flags: {"swade-better-templates": {templates: {small: true}}}},
      {name: `${prefix} Ability`, type: "ability", flags: {"swade-better-templates": {automation: {...automation, shapes: ["cone"]}}}}
    ]);
    [qa.gear, qa.power, qa.weapon, qa.nativeGear, qa.ability] = ["Gear", "Power", "Weapon", "Unedited gear", "Ability"]
      .map(name => items.find(item => item.name === `${prefix} ${name}`));
    [qa.skill] = await qa.actor.createEmbeddedDocuments("Item", [{name: "Fighting", type: "skill"}]);
    qa.ids = {};
    for (const key of ["gear", "power", "weapon", "nativeGear", "ability"]) {
      const message = await qa[key].show();
      qa.messages.push(message); qa.ids[key] = message.id;
    }
  });
  await page.waitForFunction(() => canvas.ready && canvas.scene?.id === chatTemplatesQA.scene.id);
  const ids = await page.evaluate(() => chatTemplatesQA.ids);
  const card = key => page.locator(`#chat .message[data-message-id="${ids[key]}"]`);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  for (const [key, labels] of [["gear", ["SBT", "MBT", "S Ring"]], ["power", ["MBT", "LBT"]],
    ["weapon", ["SBT"]], ["nativeGear", ["SBT"]], ["ability", ["Cone"]]]) {
    await card(key).locator(".template-controls").waitFor();
    await settle();
    assert.equal(await card(key).locator(".template-controls").count(), 1, key);
    assert.equal(await card(key).locator(".sbt-chat-place").count(), 0, key);
    assert.deepEqual(await card(key).locator(".template-controls button[data-template]").allTextContents(), labels, key);
    assert.equal(await card(key).locator("[data-sbt-cast-options]").count(), 0, "No empty cast-options dialog");
    assert.equal(await card(key).locator(".template-controls").evaluate(group => {
      const bounds = group.getBoundingClientRect();
      return [...group.querySelectorAll("button")].every(button => {
        const rect = button.getBoundingClientRect();
        return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
      });
    }), true, `${key}: buttons fit inside the card controls`);
  }
  console.log("PASS gear, weapon and power cards show one section of named templates, including unedited gear");
  const abilityBuilder = await page.evaluate(async () => {
    const sheet = chatTemplatesQA.ability.sheet;
    await sheet.render({force: true});
    const available = !!sheet.element.querySelector('.templates .sbt-open-builder');
    await sheet.close();
    return available;
  });
  assert.equal(abilityBuilder, true, "Ability sheets offer the builder below Possible Templates");

  // Reproduce a renderer placing controls outside the native item card.
  await page.evaluate(() => {
    const qa = chatTemplatesQA;
    const message = game.messages.get(qa.ids.power);
    const root = ui.chat.element.querySelector(`[data-message-id="${message.id}"]`);
    const content = root.querySelector(".message-content");
    content.append(qa.api.castTemplateControls(qa.power, message, null, content));
    Hooks.callAll("renderChatMessageHTML", message, root, {});
    Hooks.callAll("renderChatMessageHTML", message, root, {});
  });
  await settle();
  assert.equal(await card("power").locator(".template-controls").count(), 1);
  assert.deepEqual(await card("power").locator("button[data-template]").allTextContents(), ["MBT", "LBT"]);
  console.log("PASS sibling controls and repeated chat render hooks are reconciled without duplicates");

  const hudId = await page.evaluate(async () => {
    const qa = chatTemplatesQA;
    const flags = {"swade-hud": {powerCast: {itemUuid: qa.power.uuid, modifiers: [], modifierOptions: {}}}};
    const interim = {flags, isContentVisible: true};
    if (qa.api.castTemplateControls(qa.power, interim, null, document.createElement("div")) !== null) {
      throw new Error("HUD interim controls must wait for the final card");
    }
    const roll = await new Roll("1d6").evaluate();
    const message = await ChatMessage.create({content: "<div class='swade-roll-message'>HUD cast</div>",
      speaker: ChatMessage.getSpeaker({actor: qa.actor}), rolls: [roll], flags});
    qa.messages.push(message);
    return message.id;
  });
  const hud = page.locator(`#chat .message[data-message-id="${hudId}"]`);
  await hud.locator(".swade-hud-power-cast .template-controls").waitFor();
  await settle();
  assert.equal(await hud.locator(".template-controls").count(), 1);
  assert.deepEqual(await hud.locator("button[data-template]").allTextContents(), ["MBT", "LBT"]);
  console.log("PASS asynchronous HUD and Better Setting integration produces one Available Templates section");

  const rollCards = [];
  for (const [action, name, labels] of [["attack", "weapon", ["SBT"]], ["damage", "weapon", ["SBT"]], ["attribute", "gear", ["SBT", "MBT", "S Ring"]]]) {
    await page.evaluate(({action, name}) => {
      const qa = chatTemplatesQA;
      qa.rolled = null;
      const item = qa[name];
      const pending = action === "damage" ? item.rollDamage() : action === "attack" ? qa.actor.rollSkill(qa.skill.id, {item}) : qa.actor.rollAttribute("agility", {item});
      void pending.then(roll => {
        qa.rolled = roll?.messageId;
        if (qa.rolled) qa.messages.push(game.messages.get(qa.rolled));
      });
    }, {action, name});
    await page.locator('.roll-dialog button[type="submit"]:not([name="extra"])').click();
    const messageId = await page.waitForFunction(() => chatTemplatesQA.rolled).then(handle => handle.jsonValue());
    await page.waitForFunction(() => !document.querySelector(".roll-dialog"));
    const rolled = page.locator(`#chat .message[data-message-id="${messageId}"]`);
    await rolled.locator(".template-controls").waitFor();
    assert.deepEqual(await rolled.locator("button[data-template]").allTextContents(), labels, action);
    rollCards.push({messageId, preset: "sbt", card: rolled});
  }
  console.log("PASS native weapon attack and damage rolls and gear trait rolls offer their configured templates");

  // Capture the placement request without asking the test to interactively place a region.
  await page.evaluate(() => {
    const qa = chatTemplatesQA;
    qa.originalPlace = canvas.regions.placeRegion;
    canvas.regions.placeRegion = async function (data, options) {
      qa.placementData = data;
      qa.placements.push({preset: data.flags.swade.preset, messageId: data.flags["swade-better-templates"].chatMessageId});
      return null;
    };
  });
  await card("gear").locator('button[data-template="sbt"]').click();
  await card("power").locator('button[data-template="mbt"]').click();
  await hud.locator('button[data-template="lbt"]').click();
  for (const {card: rolled} of rollCards) await rolled.locator('button[data-template="sbt"]').click();
  assert.deepEqual(await page.evaluate(() => chatTemplatesQA.placements), [
    {preset: "sbt", messageId: ids.gear}, {preset: "mbt", messageId: ids.power}, {preset: "lbt", messageId: hudId},
    ...rollCards.map(({preset, messageId}) => ({preset, messageId}))
  ]);
  await page.evaluate(async () => {
    const qa = chatTemplatesQA;
    const [region] = await qa.scene.createEmbeddedDocuments("Region", [qa.placementData]);
    qa.region = region;
  });
  await page.waitForFunction(() => chatTemplatesQA.region.getFlag("swade-better-templates", "managed")?.initialized);
  assert.equal(await page.evaluate(() => chatTemplatesQA.region.getFlag("swade-better-templates", "managed").itemUuid === chatTemplatesQA.gear.uuid), true);
  console.log("PASS named buttons request their exact shape once and retain originating chat IDs");
  assert.deepEqual(errors, []);
} finally {
  await page.evaluate(async () => {
    if (game.world?.id !== "templates-qa" || !globalThis.chatTemplatesQA) return;
    const qa = chatTemplatesQA;
    if (qa.originalPlace) canvas.regions.placeRegion = qa.originalPlace;
    for (const message of qa.messages) if (game.messages.has(message.id)) await message.delete();
    await qa.actor?.delete();
    await qa.scene?.delete();
    delete globalThis.chatTemplatesQA;
  }).catch(error => console.error("Chat QA cleanup", error));
  await browser.close();
}
