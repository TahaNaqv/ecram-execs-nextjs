import assert from "node:assert/strict";
import test from "node:test";
import { sameConciergePlace, samePickupAndDropoff } from "../lib/concierge/places.ts";
import { readLocationEdit } from "../lib/concierge/change-intent.ts";

test("the same place matches by id, nearby coordinates, or normalized name", () => {
  assert.equal(sameConciergePlace({ id: "curated-schiphol", text: "Schiphol" }, { id: "curated-schiphol", text: "Other label" }), true);
  assert.equal(
    sameConciergePlace(
      { text: "Hotel", lat: 52.37, lng: 4.89 },
      { text: "Elsewhere", lat: 52.3701, lng: 4.8901 },
    ),
    true,
  );
  assert.equal(sameConciergePlace({ text: "Amsterdam Airport Schiphol" }, { text: "amsterdam airport  schiphol" }), true);
  assert.equal(sameConciergePlace({ text: "Hotel Des Indes" }, { text: "Hotel Des Indes, The Hague" }), true);
  assert.equal(sameConciergePlace({ text: "Amsterdam" }, { text: "Amsterdam Centraal" }), false);
});

test("a one-way draft rejects a drop-off that repeats the pick-up", () => {
  assert.equal(samePickupAndDropoff({ mode: "oneway", from: "Schiphol", to: "schiphol" }), true);
  assert.equal(samePickupAndDropoff({ mode: "hourly", from: "Schiphol", to: "Schiphol" }), false);
  assert.equal(samePickupAndDropoff({ mode: "oneway", from: "Schiphol", to: "Rotterdam" }), false);
});

test("an unspecified location change asks which field, and a named field opens that selector", () => {
  assert.equal(readLocationEdit("give me the selector"), "ask");
  assert.equal(readLocationEdit("change location"), "ask");
  assert.equal(readLocationEdit("change the pick-up location"), "from");
  assert.equal(readLocationEdit("change drop-off"), "to");
  assert.equal(
    readLocationEdit("Pick-up (FROM)", "Would you like to change the pick-up location (FROM) or the drop-off location (TO)?"),
    "from",
  );
  assert.equal(
    readLocationEdit("Drop-off (TO)", "Would you like to change the pick-up location (FROM) or the drop-off location (TO)?"),
    "to",
  );
  assert.equal(readLocationEdit("i want to go to schipol"), null);
});
