import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function inlineModule(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    return match[1];
}

function assertModuleScriptParses(html) {
    const withoutImports = inlineModule(html).replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("adopter guidance and available controls share one action context", async () => {
    const page = await source("user/application.html");
    const controls = page.match(/function applicationGuidanceHtml\(app, actionContext\)[\s\S]*?(?=\n\s*function hasActiveHomeVisitSchedule)/)?.[0] || "";

    assert.match(page, /const actionContext = adopterApplicationActionContext\(app\)/);
    assert.match(page, /applicationContextGuidanceHtml\(actionContext\)/);
    assert.match(page, /applicationGuidanceHtml\(app, actionContext\)/);
    assert.equal((page.match(/\$\{applicationContextGuidanceHtml\(actionContext\)\}/g) || []).length, 1);
    assert.match(controls, /actionContext\.key === "respond_home_visit"[\s\S]*Confirm Schedule[\s\S]*Request Another Schedule/);
    assert.match(controls, /actionContext\.key === "provide_home_visit_availability"[\s\S]*Provide Availability/);
    assert.doesNotMatch(controls, /Action Required|Next Step/);
    assertModuleScriptParses(page);
});

test("admin guidance and buttons are rendered from the same action context", async () => {
    const page = await source("admin/application-details.html");
    const actions = page.match(/function renderDecisionActions\(appRecord, actionContext\)[\s\S]*?(?=\n\s*function setWorkflowBusy)/)?.[0] || "";

    assert.match(page, /id="adminWorkflowGuidance"/);
    assert.match(page, /const actionContext = adminApplicationActionContext\(appRecord\)/);
    assert.match(page, /renderAdminWorkflowGuidance\(actionContext\)/);
    assert.match(page, /renderDecisionActions\(appRecord, actionContext\)/);
    for (const guard of ["canMarkReviewing", "canRequestAvailability", "canProposeHomeVisit", "canApprove", "canReject"]) {
        assert.match(actions, new RegExp(`actionContext\\.${guard}`));
    }
    assert.match(page, /context\.canProposeHomeVisit[\s\S]*Propose (?:the next |a )?Home Visit/);
    assert.match(page, /context\.canApprove[\s\S]*approve or reject the application/);
    assert.match(page, /handoverStatus === "scheduled" && canCompleteHandoverNow\(\)/);
    assert.doesNotMatch(actions, /Action Required|Next Step|Waiting for the adopter/);
    assertModuleScriptParses(page);
});

test("context guidance uses existing statuses without creating workflow writes", async () => {
    const [adopter, admin] = await Promise.all([
        source("user/application.html"),
        source("admin/application-details.html")
    ]);
    const adopterContext = adopter.match(/function adopterApplicationActionContext\(app\)[\s\S]*?(?=\n\s*function applicationContextGuidanceHtml)/)?.[0] || "";
    const adminContext = admin.match(/function adminApplicationActionContext\(appRecord\)[\s\S]*?(?=\n\s*function renderAdminWorkflowGuidance)/)?.[0] || "";

    for (const context of [adopterContext, adminContext]) {
        assert.ok(context);
        assert.doesNotMatch(context, /(?:addDoc|setDoc|updateDoc|runTransaction)\(/);
        assert.doesNotMatch(context, /status:\s*"(?:archived|finalized|action_required|next_step)"/);
    }
});
