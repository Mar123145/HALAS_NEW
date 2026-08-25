import {
    doc,
    getDoc,
    runTransaction,
    serverTimestamp,
    setDoc
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-firestore.js";

function compactKey(value) {
    const source = String(value || "workflow");
    let hash = 2166136261;
    for (let index = 0; index < source.length; index += 1) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    const prefix = source.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120);
    return `${prefix || "workflow"}_${(hash >>> 0).toString(36)}`;
}

export function workflowNotificationId(eventKey, notification) {
    const audience = notification?.audience === "admin" ? "admin" : "adopter";
    return `workflow_${compactKey(`${audience}:${notification?.userId || "unknown"}:${eventKey}`)}`;
}

export async function createWorkflowNotification(db, eventKey, notification) {
    if (!eventKey || !notification?.userId || !notification?.title || !notification?.message) {
        throw new Error("A workflow notification requires an event key, recipient, title, and message.");
    }

    const notificationId = workflowNotificationId(eventKey, notification);
    const notificationRef = doc(db, "notifications", notificationId);
    const payload = {
        ...notification,
        audience: notification.audience === "admin" ? "admin" : "adopter",
        status: "unread",
        workflowEventKey: eventKey,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    };

    // Existing rules let adopters create admin-audience alerts but intentionally
    // prevent them from reading a missing notification in a transaction. A
    // deterministic create followed by an ownership-checked read on conflict
    // preserves those permissions while making retries idempotent.
    if (payload.audience === "admin") {
        try {
            await setDoc(notificationRef, payload);
            return { id: notificationId, created: true };
        } catch (error) {
            const existing = await getDoc(notificationRef).catch(() => null);
            if (existing?.exists()
                && existing.data().userId === notification.userId
                && existing.data().audience === "admin"
                && existing.data().title === notification.title
                && existing.data().type === notification.type
                && existing.data().workflowEventKey === eventKey) {
                return { id: notificationId, created: false };
            }
            throw error;
        }
    }

    return runTransaction(db, async (transaction) => {
        const existing = await transaction.get(notificationRef);
        if (existing.exists()) return { id: notificationId, created: false };

        transaction.set(notificationRef, payload);
        return { id: notificationId, created: true };
    });
}
