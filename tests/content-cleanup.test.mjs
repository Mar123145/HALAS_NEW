import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function page(path) {
    return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("public pages do not expose prototype content, fake contact details, or unsupported sample figures", async () => {
    const [home, about, contact, signup] = await Promise.all([
        page("index.html"),
        page("about.html"),
        page("contact.html"),
        page("user/signup.html")
    ]);
    const publicContent = [home, about, contact, signup].join("\n");

    for (const obsoleteText of [
        "Hero image",
        "sample website copy",
        "2,500+",
        "5,000+",
        "450+",
        "(555) 123-4567",
        "support@halas.org",
        "Donate Now",
        "Sarah Williams",
        "Michael Chen",
        "Jessica Rodriguez"
    ]) {
        assert.doesNotMatch(publicContent, new RegExp(obsoleteText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    }
    assert.doesNotMatch(home, /href="#"/);
    assert.match(home, /&copy; 2026 Healed And Loved Animal Sanctuary/);
});

test("adoption copy distinguishes application approval, reservation, handover, and completion", async () => {
    const [faq, signup, adminDashboard] = await Promise.all([
        page("faq.html"),
        page("user/signup.html"),
        page("admin/dashboard.html")
    ]);

    assert.match(faq, /Approval reserves the pet/);
    assert.match(faq, /adoption is completed only after the handover is confirmed/);
    assert.match(signup, /Approval reserves the selected pet pending handover/);
    assert.match(adminDashboard, /Approved applications awaiting handover/);
    assert.doesNotMatch(faq, /then pet adopted after approval/);
});

test("visible legacy branding and ambiguous Pending or Reserved labels are removed", async () => {
    const [adminDashboard, petDetails, savedPets] = await Promise.all([
        page("admin/dashboard.html"),
        page("admin/pet-details.html"),
        page("user/saved-pets.html")
    ]);
    const visiblePages = [adminDashboard, petDetails, savedPets].join("\n");

    assert.doesNotMatch(visiblePages, /FeedSight/);
    assert.doesNotMatch(visiblePages, /Pending or Reserved|Reserved \/ Pending Handover/);
    assert.match(petDetails, /Pending Listing Review/);
    assert.match(petDetails, /Reserved \(handover pending; managed by adoption workflow\)/);
    assert.match(savedPets, /Pending \/ Not Available/);
});

test("modal fallbacks do not expose generic prototype text", async () => {
    const paths = [
        "login.html",
        "admin-login.html",
        "forgot-password.html",
        "admin/add-pet.html",
        "user/apply.html",
        "user/signup.html",
        "user/profile.html"
    ];
    const pages = await Promise.all(paths.map(page));

    for (const html of pages) {
        assert.doesNotMatch(html, />Message content<\/p>/);
    }
});

test("visible dates use month names and visible times use 12-hour clock without seconds", async () => {
    const paths = [
        "admin/application-details.html",
        "admin/dashboard.html",
        "admin/home-evaluation.html",
        "admin/messages.html",
        "admin/pet-details.html",
        "admin/schedule-visit.html",
        "user/adoption-history.html",
        "user/application.html",
        "user/appointment.html",
        "user/dashboard.html",
        "user/messages.html",
        "user/pet-details.html"
    ];
    const pages = await Promise.all(paths.map(page));
    const visibleDateCode = pages.join("\n");

    assert.doesNotMatch(visibleDateCode, /month:\s*"short"/);
    assert.doesNotMatch(visibleDateCode, /toLocale(?:DateString|TimeString|String)\(\s*(?:\)|\[\]|undefined)/);
    assert.doesNotMatch(visibleDateCode, /escapeHtml\(option\.(?:date|availableFrom|availableUntil|preferredTime)\)/);
    assert.match(visibleDateCode, /toLocaleDateString\("en-US",\s*\{[\s\S]*?month:\s*"long"/);
    assert.match(visibleDateCode, /toLocaleTimeString\("en-US",\s*\{[\s\S]*?minute:\s*"2-digit"[\s\S]*?hour12:\s*true/);
});
