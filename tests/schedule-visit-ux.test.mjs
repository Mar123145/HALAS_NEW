import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pageUrl = new URL("../admin/schedule-visit.html", import.meta.url);

async function loadPage() {
    return readFile(pageUrl, "utf8");
}

function assertInlineModuleParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected the inline scheduling module");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("scheduler presents one compact four-step proposal flow", async () => {
    const html = await loadPage();

    assert.match(html, /id="applicationStepTitle"[^>]*>Application</);
    assert.match(html, /id="availabilityStepTitle"[^>]*>Adopter's Available Times</);
    assert.match(html, /id="exactTimeStepTitle"[^>]*>Choose Exact Time</);
    assert.match(html, /id="reviewStepTitle"[^>]*>Review Proposal</);
    assert.match(html, /id="applicationSelect"[\s\S]*?id="applicationPreview"/);
    assert.doesNotMatch(html, />Selected Application</);
    assert.doesNotMatch(html, /Appointment Schedule|Calendar overview|id="calendarPanel"/);
    assertInlineModuleParses(html);
});

test("adopter option controls the hidden date and exact-time grid", async () => {
    const html = await loadPage();

    assert.match(html, /id="visitDate" type="date" class="hidden"/);
    assert.match(html, /visitDateInput\.value = option\.date/);
    assert.match(html, /selectedDateAvailability\(\)\.filter\(\(time\) => selectedTimeFitsCurrentAvailability\(time\)\)/);
    assert.match(html, /futureTimes = times\.filter/);
    assert.match(html, /isBooked \? "Booked" : isSelected \? "Selected" : "Available"/);
    assert.match(html, /id="staffScheduleDetails"/);
    assert.match(html, /View staff schedule \/ conflicts/);
});

test("review summary contains one adopter-safe proposal and optional notes", async () => {
    const html = await loadPage();

    for (const id of ["proposalAdopter", "proposalPet", "proposalDateTime", "proposalAddress", "proposalStatus"]) {
        assert.match(html, new RegExp(`id="${id}"`));
    }
    assert.match(html, /Notes for Applicant <span[^>]*>\(optional\)<\/span>/);
    assert.match(html, />\s*Propose Home Visit\s*<\/button>/);
    assert.doesNotMatch(html, /applicationPreview\.innerHTML|scheduleSummary\.innerHTML/);
});

test("proposal messages safely recreate Lucide icons after initialization", async () => {
    const html = await loadPage();

    assert.match(html, /icon\.setAttribute\("class", tone\.iconClass\)/);
    assert.match(html, /messageIconWrap\.replaceChildren\(icon\)/);
    assert.doesNotMatch(html, /messageIcon\.className\s*=/);
});

test("existing scheduling safeguards and atomic proposal workflow remain wired", async () => {
    const html = await loadPage();

    assert.match(html, /homeVisitAvailabilityStatus === "submitted"/);
    assert.match(html, /homeVisitAddressConfirmed === true/);
    assert.match(html, /staffOperationWindows/);
    assert.match(html, /selectedTimeIsBooked\(\)/);
    assert.match(html, /scheduledAt\.getTime\(\) < Date\.now\(\)/);
    assert.match(html, /selectedTimeFitsCurrentAvailability\(visitTimeInput\.value\)/);
    assert.match(html, /await showConfirm\(/);
    assert.match(html, /await proposeHomeVisitAtomically\(db, appRecord\.id/);
    assert.match(html, /createWorkflowNotification\(db, `home-visit-proposed:/);
    assert.match(html, /role !== "admin"/);
});
