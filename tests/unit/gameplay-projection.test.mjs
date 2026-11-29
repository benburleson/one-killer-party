import assert from "node:assert/strict";
import { test } from "node:test";
import {
  projectGameplayOwnCharacter,
  projectGameplayPublic,
} from "../../src/lib/mystery-content/gameplay-projection.ts";
import { EIGHT_ROLE_PROTOTYPE_RULES, validateMysteryDefinition } from "../../src/lib/mystery-content/validate.ts";
import { syntheticMysteryPackage } from "./fixtures/synthetic-mystery-package.mjs";

function fixture() {
  const input = syntheticMysteryPackage();
  input.publicEvents.splice(1, 0,
    { id: "event-middle-order", releasePhase: "ACT_1", order: 2, script: "PUBLIC-EVENT-TWO" },
    { id: "event-later-order", releasePhase: "ACT_1", order: 3, script: "PUBLIC-EVENT-THREE" },
  );
  input.items.push(
    { id: "private-one", releasePhase: "ACT_1", audience: { kind: "CHARACTER", characterId: "role-1" }, kind: "RUMOR", text: "PRIVATE-ONE", essential: true, provenance: "HIDDEN-PROVENANCE" },
    { id: "private-three", releasePhase: "ACT_1", audience: { kind: "CHARACTER", characterId: "role-3" }, kind: "PERSONAL_KNOWLEDGE", text: "PRIVATE-THREE", essential: false, provenance: "HIDDEN-PROVENANCE" },
    { id: "private-future", releasePhase: "ACT_3", audience: { kind: "CHARACTER", characterId: "role-1" }, kind: "EVIDENCE", text: "PRIVATE-FUTURE", essential: true, provenance: "HIDDEN-PROVENANCE" },
  );
  input.objectives.push(
    { id: "objective-3", characterId: "role-1", releasePhase: "ACT_1", description: "OWN-OBJECTIVE" },
    { id: "objective-4", characterId: "role-3", releasePhase: "ACT_1", description: "OTHER-OBJECTIVE" },
    { id: "objective-5", characterId: "role-1", releasePhase: "ACT_2", description: "FUTURE-OBJECTIVE" },
  );
  const result = validateMysteryDefinition(input, EIGHT_ROLE_PROTOTYPE_RULES);
  assert.equal(result.ok, true);
  return result.definition;
}

function excludes(value, forbidden) {
  const json = JSON.stringify(value);
  for (const text of forbidden) assert.equal(json.includes(text), false, `unexpected ${text}`);
}

test("public projection releases only public Act I content in authored order", () => {
  const definition = fixture();
  assert.deepEqual(projectGameplayPublic(definition, "LOBBY"), { events: [], items: [] });
  const shuffled = { ...definition, publicEvents: [...definition.publicEvents].reverse() };
  const result = projectGameplayPublic(shuffled, "ACT_1");
  assert.deepEqual(result.events.map((event) => event.id), ["event-1", "event-middle-order", "event-later-order"]);
  assert.deepEqual(result.events.map((event) => Object.keys(event)), Array(3).fill(["id", "releasePhase", "order", "script"]));
  assert.deepEqual(result.items.map((item) => item.id), ["public-item-1"]);
  assert.deepEqual(Object.keys(result.items[0]), ["id", "releasePhase", "kind", "text"]);
  excludes(result, ["PRIVATE-", "SENTINEL-DOSSIER", "SENTINEL-BRIEFING", "SENTINEL-OBJECTIVE",
    "SENTINEL-SOLUTION", "provenance", "essential", "audience", "motiveIds", "methodIds",
    "Placeholder announcement two", "placeholder public artifact 2"]);
});

test("own projections preserve dossier and release only matching act and character", () => {
  const definition = fixture();
  const lobby = projectGameplayOwnCharacter(definition, "LOBBY", "role-1");
  const act = projectGameplayOwnCharacter(definition, "ACT_1", "role-1");
  assert.deepEqual(lobby.dossier, act.dossier);
  assert.deepEqual(lobby.dossier.character, definition.characters[0]);
  assert.deepEqual(lobby.dossier.relationships, [{
    characterId: "role-2", publicName: "Test Role 2",
    perspective: definition.startingDossiers[0].relationships[0].perspective,
  }]);
  assert.notStrictEqual(lobby.dossier.interpersonalPrompts, definition.startingDossiers[0].interpersonalPrompts);
  assert.deepEqual(lobby.items, []);
  assert.deepEqual(lobby.objectives, []);
  assert.equal("briefing" in lobby, false);
  assert.deepEqual(act.items, [{ id: "private-one", releasePhase: "ACT_1", kind: "RUMOR", text: "PRIVATE-ONE" }]);
  assert.deepEqual(act.objectives, [
    { id: "objective-1", description: definition.objectives[0].description, targetPublicName: "Test Role 2" },
    { id: "objective-3", description: "OWN-OBJECTIVE" },
  ]);
  assert.equal("briefing" in act, false);
  excludes(act, ["PRIVATE-THREE", "PRIVATE-FUTURE", "OTHER-OBJECTIVE", "FUTURE-OBJECTIVE",
    "SENTINEL-BRIEFING", "SENTINEL-SOLUTION", "provenance", "essential", "audience", "motiveIds", "methodIds"]);
});

test("murderer briefing is only available to that assigned character after start", () => {
  const definition = fixture();
  for (const phase of ["LOBBY", "ACT_1"]) {
    for (const character of definition.characters) {
      const projection = projectGameplayOwnCharacter(definition, phase, character.id);
      assert.equal("briefing" in projection, phase === "ACT_1" && character.id === "role-3");
      if (character.id !== "role-3") excludes(projection, ["SENTINEL-BRIEFING", "PRIVATE-THREE", "OTHER-OBJECTIVE"]);
      if (character.id !== "role-1") excludes(projection, ["PRIVATE-ONE", "OWN-OBJECTIVE"]);
      excludes(projection, ["SENTINEL-SOLUTION", "PRIVATE-FUTURE", "FUTURE-OBJECTIVE"]);
    }
  }
  const own = projectGameplayOwnCharacter(definition, "ACT_1", "role-3");
  assert.deepEqual(Object.keys(own.briefing), ["guiltNotice", "motive", "method", "timeline", "coverStory"]);
  assert.equal(own.items[0].kind, "PERSONAL_KNOWLEDGE");
  assert.deepEqual(own.objectives, [{ id: "objective-4", description: "OTHER-OBJECTIVE" }]);
  excludes(own.briefing, ["characterId", "releasePhase"]);
});

test("unsupported current phases and unresolved assignments fail closed", () => {
  const definition = fixture();
  for (const phase of ["ACT_2", "ACT_3", "REVEAL", "COMPLETE", "lobby", "__proto__", "", null, undefined, 1, {}]) {
    assert.equal(projectGameplayPublic(definition, phase), null);
    assert.equal(projectGameplayOwnCharacter(definition, phase, "role-1"), null);
  }
  for (const id of ["role-9", "", "Role-1", null, undefined]) {
    assert.equal(projectGameplayOwnCharacter(definition, "ACT_1", id), null);
  }
  const missingDossier = { ...definition, startingDossiers: [] };
  assert.equal(projectGameplayOwnCharacter(missingDossier, "LOBBY", "role-1"), null);
  const badRelationship = structuredClone(definition);
  badRelationship.startingDossiers[0].relationships[0].characterId = "role-9";
  assert.equal(projectGameplayOwnCharacter(badRelationship, "ACT_1", "role-1"), null);
  const badTarget = structuredClone(definition);
  badTarget.objectives[0].targetCharacterId = "role-9";
  assert.equal(projectGameplayOwnCharacter(badTarget, "ACT_1", "role-1"), null);
  assert.notEqual(projectGameplayOwnCharacter(badTarget, "LOBBY", "role-1"), null);
});

test("allowlists never copy unreviewed fields and projections are detached", () => {
  const definition = structuredClone(fixture());
  definition.characters[0].extra = "CHARACTER-LEAK";
  definition.startingDossiers[0].extra = "DOSSIER-LEAK";
  definition.startingDossiers[0].relationships[0].extra = "RELATIONSHIP-LEAK";
  definition.items[0].extra = "ITEM-LEAK";
  definition.publicEvents[0].extra = "EVENT-LEAK";
  definition.objectives[0].extra = "OBJECTIVE-LEAK";
  definition.murdererBriefing.extra = "BRIEFING-LEAK";
  const pub = projectGameplayPublic(definition, "ACT_1");
  const own = projectGameplayOwnCharacter(definition, "ACT_1", "role-1");
  const murderer = projectGameplayOwnCharacter(definition, "ACT_1", "role-3");
  excludes([pub, own, murderer], ["-LEAK"]);
  pub.events[0].script = "changed";
  pub.items[0].text = "changed";
  own.dossier.interpersonalPrompts[0] = "changed";
  own.dossier.relationships[0].perspective = "changed";
  own.items[0].text = "changed";
  own.objectives[0].description = "changed";
  murderer.briefing.motive = "changed";
  assert.notEqual(definition.publicEvents[0].script, "changed");
  assert.notEqual(definition.items[0].text, "changed");
  assert.notEqual(definition.startingDossiers[0].interpersonalPrompts[0], "changed");
  assert.notEqual(definition.startingDossiers[0].relationships[0].perspective, "changed");
  assert.notEqual(definition.items.find((item) => item.id === "private-one").text, "changed");
  assert.notEqual(definition.objectives[0].description, "changed");
  assert.notEqual(definition.murdererBriefing.motive, "changed");
});
