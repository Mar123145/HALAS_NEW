import { getApp, getApps, initializeApp } from "https://www.gstatic.com/firebasejs/10.12.4/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.4/firebase-auth.js";
import {
    collection,
    doc,
    getDocs,
    getFirestore,
    limit,
    query,
    serverTimestamp,
    where,
    writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const mount = document.getElementById("authenticatedHeader");

if (mount) {
    const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
    const auth = getAuth(app);
    const db = getFirestore(app);
    const path = window.location.pathname.replace(/\\/g, "/");
    const fileName = path.split("/").pop() || "dashboard.html";
    const isAdmin = path.includes("/admin/");
    const activeClass = "rounded-lg bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 whitespace-nowrap";
    const normalClass = "rounded-lg px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 whitespace-nowrap";

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function timestampMillis(value) {
        if (!value) return 0;
        if (typeof value.toMillis === "function") return value.toMillis();
        if (typeof value.toDate === "function") return value.toDate().getTime();
        const parsed = new Date(value).getTime();
        return Number.isFinite(parsed) ? parsed : 0;
    }

    function userActivePage() {
        if (["browse.html", "pet-details.html", "apply.html"].includes(fileName)) return "browse";
        if (fileName === "application.html") return "applications";
        if (fileName === "appointment.html") return "visits";
        if (fileName === "adoption-history.html") return "history";
        if (fileName === "messages.html") return "messages";
        if (fileName === "saved-pets.html") return "saved";
        if (fileName === "profile.html") return "profile";
        return "dashboard";
    }

    function adminActivePage() {
        if (fileName === "application-details.html") return "applications";
        if (fileName === "pet-details.html") return "pets";
        if (fileName === "add-pet.html") return "add";
        if (["schedule-visit.html", "home-evaluation.html"].includes(fileName)) return "visits";
        if (fileName === "messages.html") return "messages";
        const tab = window.location.hash.slice(1);
        return ["overview", "applications", "profiles", "pets", "visits"].includes(tab) ? tab : "overview";
    }

    function navLink(href, label, key, active, mobile = false) {
        const className = mobile
            ? `block w-full rounded-xl border px-4 py-3 text-center font-medium ${active === key ? "border-blue-200 bg-blue-50 text-blue-700" : "border-gray-200 text-gray-800 hover:bg-gray-50"}`
            : active === key ? activeClass : normalClass;
        return `<a href="${href}" data-nav-key="${key}" ${active === key ? 'aria-current="page"' : ""} class="${className}">${label}</a>`;
    }

    const userItems = [
        ["dashboard.html", "Dashboard", "dashboard"],
        ["browse.html", "Browse Pets", "browse"],
        ["application.html", "My Applications", "applications"],
        ["appointment.html", "Home Visits", "visits"],
        ["adoption-history.html", "Adoption History", "history"],
        ["messages.html", "Messages", "messages"],
        ["saved-pets.html", "Saved Pets", "saved"],
        ["profile.html", "Profile", "profile"]
    ];

    const adminItems = [
        ["dashboard.html#overview", "Overview", "overview"],
        ["dashboard.html#applications", "Applications", "applications"],
        ["dashboard.html#profiles", "Private Profiles", "profiles"],
        ["dashboard.html#pets", "Public Listings", "pets"],
        ["dashboard.html#visits", "Home Visits", "visits"],
        ["add-pet.html", "Add Animal", "add"],
        ["messages.html", "Messages", "messages"]
    ];

    function notificationMarkup() {
        return `
            <div class="relative shrink-0" data-notification-root>
                <button id="notificationBellBtn" type="button" aria-label="Notifications" aria-controls="notificationsPanel" aria-expanded="false" class="relative inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-3 text-gray-700 hover:bg-gray-50">
                    <i data-lucide="bell" class="h-5 w-5"></i>
                    <span class="hidden xl:inline text-sm font-medium">Notifications</span>
                    <span id="notificationsCount" class="hidden absolute -right-1 -top-1 min-w-5 rounded-full bg-red-500 px-1 text-center text-[11px] font-bold leading-5 text-white">0</span>
                </button>
                <section id="notificationsPanel" class="hidden fixed left-3 right-3 top-[4.5rem] z-[100] overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-3 sm:w-[22rem]" aria-label="Recent notifications">
                    <div class="flex items-center justify-between border-b border-gray-100 px-4 py-3">
                        <h2 class="font-bold text-gray-900">Notifications</h2>
                        <span class="text-xs font-medium text-gray-500">Recent updates</span>
                    </div>
                    <div id="notificationsList" class="max-h-[min(24rem,calc(100vh-6rem))] overflow-y-auto divide-y divide-gray-100">
                        <div class="p-4 text-sm text-gray-500">Loading notifications...</div>
                    </div>
                </section>
            </div>`;
    }

    function logoutButton(mobile = false) {
        return `<button ${mobile ? "" : 'id="logoutBtn"'} type="button" data-auth-logout class="${mobile
            ? "flex w-full items-center justify-center gap-2 rounded-xl border border-gray-200 px-4 py-3 font-medium text-gray-800 hover:bg-gray-50"
            : "hidden sm:inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-gray-200 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50"}">
            <i data-lucide="log-out" class="h-4 w-4"></i>Log Out
        </button>`;
    }

    function renderHeader() {
        const active = isAdmin ? adminActivePage() : userActivePage();
        const items = isAdmin ? adminItems : userItems;
        const desktopItems = items.map(([href, label, key]) => navLink(href, label, key, active)).join("");
        const mobileItems = items.map(([href, label, key]) => navLink(href, label, key, active, true)).join("");

        mount.className = "sticky top-0 z-50 min-h-16 border-b border-gray-200 bg-white/95 backdrop-blur";
        mount.innerHTML = `
            <nav aria-label="${isAdmin ? "Admin" : "Adopter"} navigation">
                <div class="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
                    <a href="dashboard.html" class="shrink-0 text-2xl font-bold text-blue-600">HALAS</a>
                    <div class="hidden min-w-0 flex-1 items-center justify-end gap-1 lg:flex" data-desktop-navigation>${desktopItems}</div>
                    <div class="flex shrink-0 items-center gap-2">
                        ${notificationMarkup()}
                        ${logoutButton()}
                        <button id="headerMenuButton" type="button" aria-label="Open navigation menu" aria-expanded="false" aria-controls="headerMobileMenu" class="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50 lg:hidden">
                            <i data-lucide="menu" class="h-5 w-5"></i>
                        </button>
                    </div>
                </div>
                <div id="headerMobileMenu" class="hidden border-t border-gray-200 bg-white px-4 py-4 shadow-lg lg:hidden">
                    <div class="mx-auto max-w-7xl space-y-2" data-mobile-navigation>${mobileItems}${logoutButton(true)}</div>
                </div>
            </nav>`;
        mount.dataset.headerReady = "true";
        if (window.lucide) window.lucide.createIcons();
    }

    renderHeader();

    const mobileButton = document.getElementById("headerMenuButton");
    const mobileMenu = document.getElementById("headerMobileMenu");
    mobileButton.addEventListener("click", () => {
        const opening = mobileMenu.classList.contains("hidden");
        mobileMenu.classList.toggle("hidden", !opening);
        mobileButton.setAttribute("aria-expanded", String(opening));
        mobileButton.setAttribute("aria-label", opening ? "Close navigation menu" : "Open navigation menu");
        mobileButton.innerHTML = `<i data-lucide="${opening ? "x" : "menu"}" class="h-5 w-5"></i>`;
        if (window.lucide) window.lucide.createIcons();
    });

    mount.querySelectorAll("[data-auth-logout]").forEach((button) => {
        button.addEventListener("click", async () => {
            await signOut(auth);
            window.location.replace(isAdmin ? "../admin-login.html" : "../login.html");
        });
    });

    if (isAdmin) {
        const setAdminActiveNavigation = (tab) => {
            mount.querySelectorAll("[data-nav-key]").forEach((item) => {
                const active = item.dataset.navKey === tab;
                const mobile = Boolean(item.closest("[data-mobile-navigation]"));
                item.className = mobile
                    ? `block w-full rounded-xl border px-4 py-3 text-center font-medium ${active ? "border-blue-200 bg-blue-50 text-blue-700" : "border-gray-200 text-gray-800 hover:bg-gray-50"}`
                    : active ? activeClass : normalClass;
                if (active) item.setAttribute("aria-current", "page");
                else item.removeAttribute("aria-current");
            });
        };
        mount.querySelectorAll("[data-nav-key]").forEach((item) => {
            const tab = item.dataset.navKey;
            if (fileName !== "dashboard.html" || !["overview", "applications", "profiles", "pets", "visits"].includes(tab)) return;
            item.addEventListener("click", (event) => {
                event.preventDefault();
                if (window.switchTab) window.switchTab(tab);
                setAdminActiveNavigation(tab);
                window.history.replaceState(null, "", `#${tab}`);
                mobileMenu.classList.add("hidden");
                mobileButton.setAttribute("aria-expanded", "false");
            });
        });
        const connectDashboardTabs = () => {
            if (fileName !== "dashboard.html" || typeof window.switchTab !== "function" || window.switchTab.sharedHeaderConnected) return;
            const switchTab = window.switchTab;
            window.switchTab = function (tab, ...args) {
                const result = switchTab.call(this, tab, ...args);
                if (["overview", "applications", "profiles", "pets", "visits"].includes(tab)) {
                    setAdminActiveNavigation(tab);
                }
                return result;
            };
            window.switchTab.sharedHeaderConnected = true;
        };
        if (document.readyState === "complete") connectDashboardTabs();
        else document.addEventListener("DOMContentLoaded", connectDashboardTabs, { once: true });
        const initialTab = adminActivePage();
        if (fileName === "dashboard.html" && initialTab !== "overview") {
            window.addEventListener("load", () => window.switchTab?.(initialTab), { once: true });
        }
    }

    {
        const notificationRoot = mount.querySelector("[data-notification-root]");
        const notificationButton = document.getElementById("notificationBellBtn");
        const notificationPanel = document.getElementById("notificationsPanel");
        const notificationList = document.getElementById("notificationsList");
        const notificationCount = document.getElementById("notificationsCount");
        let visibleNotifications = [];
        let notificationsPromise = null;
        let loadedUserId = "";
        let markingRead = false;

        function isVisibleNotification(notification) {
            const audience = String(notification.audience || "adopter").trim().toLowerCase();
            return isAdmin ? audience === "admin" : audience !== "admin";
        }

        function updateBadge() {
            const unread = visibleNotifications.filter((item) => String(item.status || "unread").trim().toLowerCase() === "unread").length;
            notificationCount.textContent = unread > 99 ? "99+" : String(unread);
            notificationCount.classList.toggle("hidden", unread === 0);
        }

        function renderNotifications() {
            if (!visibleNotifications.length) {
                notificationList.innerHTML = `<div class="p-5 text-center"><i data-lucide="bell" class="mx-auto h-8 w-8 text-gray-300"></i><p class="mt-2 font-semibold text-gray-800">No notifications yet</p><p class="mt-1 text-sm text-gray-500">Your updates will appear here.</p></div>`;
            } else {
                notificationList.innerHTML = visibleNotifications.slice(0, 3).map((item) => `
                    <article class="flex gap-3 p-4">
                        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-blue-50"><i data-lucide="bell" class="h-4 w-4 text-blue-600"></i></div>
                        <div class="min-w-0"><h3 class="font-semibold text-gray-900">${escapeHtml(item.title || "Notification")}</h3><p class="mt-1 text-sm text-gray-600">${escapeHtml(item.message || "You have a new update.")}</p></div>
                    </article>`).join("");
            }
            updateBadge();
            if (window.lucide) window.lucide.createIcons();
        }

        async function loadNotifications(user) {
            if (!user || loadedUserId === user.uid) return;
            loadedUserId = user.uid;
            try {
                const notificationsQuery = isAdmin
                    ? query(collection(db, "notifications"), where("audience", "==", "admin"), limit(20))
                    : query(collection(db, "notifications"), where("userId", "==", user.uid), limit(20));
                const snapshot = await getDocs(notificationsQuery);
                visibleNotifications = snapshot.docs
                    .map((snapshotDoc) => ({ id: snapshotDoc.id, ...snapshotDoc.data() }))
                    .filter(isVisibleNotification)
                    .sort((a, b) => timestampMillis(b.createdAt || b.updatedAt) - timestampMillis(a.createdAt || a.updatedAt));
                renderNotifications();
            } catch (error) {
                console.warn(`Could not load ${isAdmin ? "admin" : "adopter"} notifications:`, error);
                notificationList.innerHTML = `<div class="p-4 text-sm text-red-700">Notifications are temporarily unavailable.</div>`;
            }
        }

        async function markNotificationsRead() {
            if (markingRead) return;
            const unread = visibleNotifications.filter((item) => String(item.status || "unread").trim().toLowerCase() === "unread");
            if (!unread.length) return;
            markingRead = true;
            const previousNotifications = visibleNotifications;
            try {
                const readIds = new Set(unread.map((item) => item.id));
                visibleNotifications = visibleNotifications.map((item) => readIds.has(item.id) ? { ...item, status: "read" } : item);
                updateBadge();

                const batch = writeBatch(db);
                unread.forEach((item) => batch.update(doc(db, "notifications", item.id), {
                    status: "read",
                    updatedAt: serverTimestamp()
                }));
                await batch.commit();
            } catch (error) {
                console.warn("Could not mark notifications as read:", error);
                visibleNotifications = previousNotifications;
                updateBadge();
            } finally {
                markingRead = false;
            }
        }

        onAuthStateChanged(auth, (user) => {
            if (!user) return;
            notificationsPromise = loadNotifications(user);
        });

        notificationButton.addEventListener("click", async (event) => {
            event.stopPropagation();
            const opening = notificationPanel.classList.contains("hidden");
            notificationPanel.classList.toggle("hidden", !opening);
            notificationButton.setAttribute("aria-expanded", String(opening));
            if (opening) {
                if (notificationsPromise) await notificationsPromise;
                await markNotificationsRead();
            }
        });

        document.addEventListener("click", (event) => {
            if (!notificationPanel.classList.contains("hidden") && !notificationRoot.contains(event.target)) {
                notificationPanel.classList.add("hidden");
                notificationButton.setAttribute("aria-expanded", "false");
            }
        });
        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                notificationPanel.classList.add("hidden");
                notificationButton.setAttribute("aria-expanded", "false");
            }
        });
    }
}
