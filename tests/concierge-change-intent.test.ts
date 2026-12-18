import assert from "node:assert/strict";
import test from "node:test";
import {
  hasExplicitEditCue,
  pendingChangeField,
  readChangeIntent,
} from "../lib/concierge/change-intent.ts";

const bookingPhoneAsk =
  "Almost done. Please share your mobile number with country code, and tell me whether this is a business or private trip. I will book this with you as the traveller, unless you tell me it is for someone else.";

test("a booking mobile-number prompt is not a pending contact edit", () => {
  assert.equal(pendingChangeField(bookingPhoneAsk), null);
  assert.equal(pendingChangeField("Please share your mobile number with country code."), null);
  assert.equal(pendingChangeField("May I have your email address first, so I can assist you?"), null);
});

test("only new-value prompts count as pending edits", () => {
  assert.equal(pendingChangeField("What is the new email address?"), "email");
  assert.equal(pendingChangeField("What is the new full name?"), "name");
  assert.equal(pendingChangeField("What is the new mobile number, with country code?"), "phone");
  assert.equal(pendingChangeField("What would you like to change?"), "any");
});

test("a phone and trip-type answer is not an edit intent", () => {
  const message = "03349440201 ,business trip";
  assert.equal(hasExplicitEditCue(message), false);
  assert.equal(readChangeIntent(message, { lastAssistant: bookingPhoneAsk }), null);
  assert.equal(readChangeIntent(message, { lastAssistant: bookingPhoneAsk, allowBareField: true }), null);
});

test("explicit contact edits are recognised", () => {
  assert.equal(hasExplicitEditCue("change my email to maria@example.com"), true);
  assert.equal(hasExplicitEditCue("actually my phone is +31612345678"), true);
  assert.equal(hasExplicitEditCue("wijzig mijn naam naar Maria Janssen"), true);
  assert.equal(readChangeIntent("change my name to Maria Janssen"), "name");
  assert.equal(readChangeIntent("actually my email is maria@example.com"), "email");
});

test("a bare field name only counts when the caller opts in or asked what to change", () => {
  assert.equal(readChangeIntent("email"), null);
  assert.equal(readChangeIntent("email", { allowBareField: true }), "email");
  assert.equal(readChangeIntent("email", { lastAssistant: "What would you like to change?" }), "email");
});
