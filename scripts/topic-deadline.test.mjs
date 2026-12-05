import assert from "node:assert/strict";
import { topicChoiceDeadline, topicChoiceClosed } from "../topic-deadline.js";

const standalone = { choice_due_at: "2026-12-04T19:00:00-03:00" };
assert.equal(topicChoiceDeadline(standalone), "2026-12-04T22:00:00.000Z");
assert.equal(topicChoiceClosed(standalone, null, Date.parse("2026-12-04T21:59:59Z")), false);
assert.equal(topicChoiceClosed(standalone, null, Date.parse("2026-12-04T22:00:00Z")), true);
const linked = { activity_id: "a", choice_due_at: "2026-12-04T22:00:00Z" };
const activity = { due_at: "2026-12-18T22:00:00Z", additional_due_dates: ["2026-12-19T22:00:00Z"] };
assert.equal(topicChoiceDeadline(linked, activity), "2026-12-19T22:00:00.000Z");
assert.equal(topicChoiceClosed({}, null, 0), true);
console.log("Topic deadline tests passed.");
