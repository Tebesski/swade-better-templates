# SWADE Better Templates

Template automation for Foundry VTT v14 and SWADE 6.0.0 or newer. Requires SWADE Better Setting. Integrates with SWADE Better Effects, SWADE Better Powers, and supported SWADE HUD cast cards.

Read the [complete Codex guide](docs/CODEX_GUIDE.md) to configure powers and items, use all behaviors, build raises and modifiers, connect effects and maintenance, and validate the resulting automation.

The [example factory](docs/examples/automations.mjs) constructs ten reusable patterns without modifying the world. It includes instant damage, Damage Field, cover, terrain, fear requests, restrictions, repulsion, a light ring, an effect aura, and combined damage/area variants.

Start a Codex task with this instruction.

```text
Read docs/CODEX_GUIDE.md in swade-better-templates. Inspect the requested
actor-owned item and its existing automation. Build and validate the
requested behavior using the installed module APIs, preserving unrelated
item data. Use the guide's recipes and verification workflow.
```

Development checks are `npm run check`, `npm test`, and the separately configured `npm run test:foundry`. Read the guide before running live QA or changing world data.

## Evasion

Add **Evasion** under Region Behaviors to offer an Evasion roll on placement. It defaults to Agility at −2 against TN 4. Choose a different trait, modifier, flags, or note in the behavior editor. **Modify Evasion** in a raise or modifier adds to the roll modifier and can replace the trait, add flags, or append a note. **Send Chat Message** can accompany it using the On placement trigger.

Placement selects tokens eligible for at least one enabled behavior, using the resolved cast options, dispositions, and target flags. **Hostiles** matches hostile token disposition. Evasion posts one public card with a roll control for each affected actor, including when automatic token selection is disabled. Results and free or Benny rerolls stay on that card. The GM adjudicates the result and any repositioning. See [asset credits](license.md) for the notification sound.

With Better Effects active, damage resolution applies **Prone (Area Effect)** to subtract 4 damage for each prone target at least 3″ from the attacker. Template damage receives the `area-effect` flag automatically. Use the same flag for area attacks rolled outside a template.
