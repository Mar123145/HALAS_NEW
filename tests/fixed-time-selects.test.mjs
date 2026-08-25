import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { fixedTimeValues, formatFixedTime } from "../fixed-time-selects.mjs";

const rootUrl = new URL("../", import.meta.url);
const timeEntryPages = [
    "user/application.html",
    "user/appointment.html",
    "user/dashboard.html",
    "admin/application-details.html",
    "admin/dashboard.html"
];

test("fixed time values use compact 30-minute increments and 12-hour labels", () => {
    assert.deepEqual(
        fixedTimeValues({ start: "18:00", end: "19:00" }),
        ["18:00", "18:30", "19:00"]
    );
    assert.equal(formatFixedTime("06:00"), "6:00 AM");
    assert.equal(formatFixedTime("18:30"), "6:30 PM");
});

test("every manual time-entry page uses the shared fixed-time selector", async () => {
    const pages = await Promise.all(timeEntryPages.map(async (path) => ({
        path,
        source: await readFile(new URL(path, rootUrl), "utf8")
    })));

    for (const { path, source } of pages) {
        assert.doesNotMatch(source, /type="time"|datetime-local/, `${path} still allows minute-by-minute entry`);
        assert.match(source, /data-fixed-time/, `${path} is missing a fixed-time select`);
        assert.match(source, /initializeFixedTimeSelects/, `${path} does not initialize the shared options`);
    }
});

test("Home Visit staff buttons include half-hour slots without database work", async () => {
    const [scheduler, helper] = await Promise.all([
        readFile(new URL("admin/schedule-visit.html", rootUrl), "utf8"),
        readFile(new URL("fixed-time-selects.mjs", rootUrl), "utf8")
    ]);

    assert.match(scheduler, /fixedTimeValues\(\{ start: "09:00", end: "11:30" \}\)/);
    assert.match(scheduler, /data-time="\$\{time\}"/);
    assert.doesNotMatch(helper, /getFirestore|collection\(|getDocs|setDoc|updateDoc|addDoc/);
});
