import assert from "node:assert/strict";
import test from "node:test";
import { applyContactTurn, isValidEmail, nextContactStamp, normalizeContactPatch } from "../lib/concierge/contact.ts";

const trip = {
  name: "Alex Example",
  email: "alex@example.com",
  from: "Schiphol",
  to: "Amsterdam",
  mode: "oneway",
  vehicle: "range_rover",
};

test("initial capture accepts name and email together", () => {
  const turn = applyContactTurn({ draft: {}, message: "Jane Doe jane@example.com", locale: "en" });
  assert.equal(turn.complete, true);
  assert.equal(turn.stop, true);
  assert.equal(turn.updated, false);
  assert.equal(turn.resume, null);
  assert.equal(turn.invalidEmail, false);
  assert.equal(turn.draft.name, "Jane Doe");
  assert.equal(turn.draft.email, "jane@example.com");
  assert.match(turn.reply ?? "", /Thank you, Jane Doe\. How can I assist with your ride booking\?/);
  assert.doesNotMatch(turn.reply ?? "", /updated/i);
  assert.equal(turn.contact.visitorName, "Jane Doe");
  assert.equal(turn.contact.contactName, "Jane Doe");
  assert.equal(turn.contact.visitorEmail, "jane@example.com");
  assert.equal(turn.contact.contactEmail, "jane@example.com");
});

test("initial capture accepts name and email one at a time", () => {
  const name = applyContactTurn({ draft: {}, message: "Jane Doe", locale: "en" });
  assert.equal(name.complete, false);
  assert.equal(name.stop, true);
  assert.equal(name.draft.name, "Jane Doe");
  assert.match(name.reply ?? "", /email/i);

  const email = applyContactTurn({
    draft: name.draft,
    message: "jane@example.com",
    lastAssistant: name.reply ?? "",
    locale: "en",
  });
  assert.equal(email.complete, true);
  assert.equal(email.draft.name, "Jane Doe");
  assert.equal(email.draft.email, "jane@example.com");
  assert.equal(email.stop, true);
  assert.equal(email.updated, false);
  assert.match(email.reply ?? "", /Thank you, Jane Doe/);
  assert.doesNotMatch(email.reply ?? "", /updated/i);
});

test("invalid email is rejected and contact stays incomplete", () => {
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail("alex@company"), false);
  const turn = applyContactTurn({ draft: { name: "Jane Doe" }, message: "my email is alex@company", locale: "en" });
  assert.equal(turn.invalidEmail, true);
  assert.equal(turn.stop, true);
  assert.equal(turn.complete, false);
  assert.equal(turn.draft.email, undefined);
  assert.match(turn.reply ?? "", /valid email/i);
});

test("editing the name keeps the email and the trip", () => {
  const turn = applyContactTurn({
    draft: trip,
    message: "change my name to Maria Janssen",
    locale: "en",
  });
  assert.equal(turn.updated, true);
  assert.equal(turn.stop, true);
  assert.equal(turn.draft.name, "Maria Janssen");
  assert.equal(turn.draft.email, "alex@example.com");
  assert.equal(turn.draft.from, "Schiphol");
  assert.equal(turn.draft.vehicle, "range_rover");
  assert.match(turn.reply ?? "", /Maria Janssen/);
  assert.doesNotMatch(turn.reply ?? "", /recommend|choose a car|add-on/i);
});

test("editing the email keeps the name and the conversation context", () => {
  const turn = applyContactTurn({
    draft: trip,
    message: "actually my email is maria@example.com",
    locale: "en",
  });
  assert.equal(turn.updated, true);
  assert.equal(turn.stop, true);
  assert.equal(turn.draft.email, "maria@example.com");
  assert.equal(turn.draft.name, "Alex Example");
  assert.equal(turn.draft.to, "Amsterdam");
  assert.equal(turn.draft.mode, "oneway");
  assert.match(turn.reply ?? "", /maria@example.com/);
});

test("a Dutch name change confirms in Dutch and does not reset the draft", () => {
  const turn = applyContactTurn({
    draft: trip,
    message: "wijzig mijn naam naar Maria Janssen",
    locale: "nl",
  });
  assert.equal(turn.draft.name, "Maria Janssen");
  assert.equal(turn.draft.email, "alex@example.com");
  assert.equal(turn.draft.from, "Schiphol");
  assert.match(turn.reply ?? "", /bijgewerkt/);
});

test("a captured contact is not asked for again on a later question", () => {
  const turn = applyContactTurn({
    draft: trip,
    message: "How much does a journey cost?",
    locale: "en",
  });
  assert.equal(turn.stop, false);
  assert.equal(turn.reply, null);
  assert.equal(turn.draft.name, trip.name);
  assert.equal(turn.draft.email, trip.email);
});

test("a repeated contact patch keeps the same timestamp", () => {
  const existing = { name: "Jane Doe", email: "jane@example.com", at: "2026-12-18T08:00:00.000Z" };
  assert.equal(nextContactStamp(existing, { name: "Jane Doe", email: "jane@example.com" }, "2026-12-18T09:00:00.000Z"), existing.at);
  assert.equal(
    nextContactStamp(existing, { name: "Jane Doe", email: "new@example.com" }, "2026-12-18T09:00:00.000Z"),
    "2026-12-18T09:00:00.000Z",
  );
});

test("contact patch accepts either alias and rejects a bad email", () => {
  const emailOnly = normalizeContactPatch({ contactEmail: "Maria@Example.com" });
  assert.equal(emailOnly.ok, true);
  if (emailOnly.ok) assert.deepEqual(emailOnly.patch, { email: "maria@example.com" });

  const nameOnly = normalizeContactPatch({ visitorName: "Maria Janssen" });
  assert.equal(nameOnly.ok, true);
  if (nameOnly.ok) assert.equal(nameOnly.patch.name, "Maria Janssen");

  const bad = normalizeContactPatch({ visitorEmail: "maria@company" });
  assert.equal(bad.ok, false);
});

test("a new chat asks for name and email before anything else", () => {
  const turn = applyContactTurn({ draft: {}, message: "Which cars do you have?", locale: "en" });
  assert.equal(turn.stop, true);
  assert.equal(turn.complete, false);
  assert.match(turn.reply ?? "", /name and email/i);
});

test("a comma against the email still leaves the full name", () => {
  const tight = applyContactTurn({ draft: {}, message: "aish murtaza ,aishmurtaza584@gmail.com", locale: "en" });
  assert.equal(tight.draft.name, "Aish Murtaza");
  assert.equal(tight.draft.email, "aishmurtaza584@gmail.com");
  assert.equal(tight.updated, false);
  assert.match(tight.reply ?? "", /Thank you, Aish Murtaza\. How can I assist with your ride booking\?/);
  assert.doesNotMatch(tight.reply ?? "", /updated/i);

  const spaced = applyContactTurn({ draft: {}, message: "aish murtaza, aishmurtaza584@gmail.com", locale: "en" });
  assert.equal(spaced.draft.name, "Aish Murtaza");
  assert.equal(spaced.draft.email, "aishmurtaza584@gmail.com");
});

test("an email on its own asks for the full name", () => {
  const turn = applyContactTurn({ draft: {}, message: "aishmurtaza584@gmail.com", locale: "en" });
  assert.equal(turn.complete, false);
  assert.equal(turn.stop, true);
  assert.equal(turn.draft.email, "aishmurtaza584@gmail.com");
  assert.equal(turn.draft.name, undefined);
  assert.match(turn.reply ?? "", /full name/i);
  assert.doesNotMatch(turn.reply ?? "", /updated|ride booking/i);
});

test("the first name and email continue the earlier booking request", () => {
  const turn = applyContactTurn({
    draft: {},
    message: "aish murtaza ,aishmurtaza584@gmail.com",
    priorMessages: ["I would like to book a ride."],
    locale: "en",
  });
  assert.equal(turn.complete, true);
  assert.equal(turn.updated, false);
  assert.equal(turn.stop, false);
  assert.equal(turn.resume, "I would like to book a ride.");
  assert.equal(turn.draft.name, "Aish Murtaza");
  assert.match(turn.reply ?? "", /Thank you, Aish Murtaza\. How can I assist with your ride booking\?/);
  assert.doesNotMatch(turn.reply ?? "", /updated/i);
});

test("a name that was empty is saved without saying it was updated", () => {
  const turn = applyContactTurn({
    draft: { email: "alex@example.com" },
    message: "change my name to Maria Janssen",
    locale: "en",
  });
  assert.equal(turn.updated, false);
  assert.equal(turn.stop, true);
  assert.equal(turn.draft.name, "Maria Janssen");
  assert.equal(turn.draft.email, "alex@example.com");
  assert.match(turn.reply ?? "", /Thank you, Maria Janssen/);
  assert.doesNotMatch(turn.reply ?? "", /updated/i);
});
