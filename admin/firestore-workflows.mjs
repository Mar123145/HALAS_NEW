import {
    collection,
    doc,
    getDoc,
    getDocs,
    query,
    runTransaction,
    serverTimestamp,
    where
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-firestore.js";

const ACTIVE_APPLICATION_STATUSES = new Set([
    "pending",
    "reviewing",
    "under review",
    "visit scheduled",
    "visit completed"
]);

const WITHDRAWABLE_APPLICATION_STATUSES = new Set([
    "pending",
    "reviewing",
    "under review",
    "visit scheduled",
    "visit completed"
]);

function normalizedStatus(value, fallback = "") {
    return String(value || fallback).trim().toLowerCase();
}

function workflowConflict(code, message) {
    const error = new Error(message);
    error.name = "WorkflowConflictError";
    error.workflowCode = code;
    return error;
}

function normalizedDecisionReason(value, label = "reason") {
    const reason = String(value || "").trim();
    if (!reason) {
        throw workflowConflict(`missing-${label}`, `Enter a ${label.replaceAll("-", " ")} before continuing.`);
    }
    if (reason.length > 500) {
        throw workflowConflict(`${label}-too-long`, `Keep the ${label.replaceAll("-", " ")} to 500 characters or fewer.`);
    }
    return reason;
}

function requireDocument(snapshot, code, message) {
    if (!snapshot.exists()) throw workflowConflict(code, message);
    return snapshot.data();
}

function sameInstant(left, right) {
    const leftMillis = left?.toMillis ? left.toMillis() : new Date(left).getTime();
    const rightMillis = right?.toMillis ? right.toMillis() : new Date(right).getTime();
    return Number.isFinite(leftMillis) && leftMillis === rightMillis;
}

export function isWorkflowConflict(error) {
    return error?.name === "WorkflowConflictError"
        || error?.code === "aborted"
        || error?.code === "failed-precondition"
        || error?.code === "permission-denied";
}

export function visitSlotId(scheduledAt) {
    const millis = scheduledAt instanceof Date
        ? scheduledAt.getTime()
        : scheduledAt?.toMillis?.();
    // HALAS currently uses one global, minute-granularity visit calendar. An
    // epoch-millisecond key represents the instant independently of browser
    // locale/timezone and gives every client the same Firestore document ID.
    if (!Number.isFinite(millis) || millis % 60_000 !== 0) {
        throw workflowConflict("invalid-visit-time", "Choose a valid visit date and time.");
    }
    return String(millis);
}

export function visitSlotKey(scheduledAt) {
    return Number(visitSlotId(scheduledAt));
}

export function canWithdrawApplication(status) {
    return WITHDRAWABLE_APPLICATION_STATUSES.has(normalizedStatus(status));
}

export function isPetAvailableForApplication(pet) {
    return normalizedStatus(pet?.status) === "available"
        && ["", "available"].includes(normalizedStatus(pet?.adoptionStatus))
        && (pet?.activeAdoptionId ?? null) === null;
}

export async function createApplicationAtomically(db, userId, petId, applicationData) {
    if (!userId) throw workflowConflict("user-missing", "Your signed-in account is unavailable.");
    if (!petId) throw workflowConflict("pet-missing", "Please choose a pet before applying.");

    const petRef = doc(db, "pets", petId);
    const applicationId = `${userId}_${petId}`;
    const applicationRef = doc(db, "applications", applicationId);

    try {
        return await runTransaction(db, async (transaction) => {
            const petSnapshot = await transaction.get(petRef);
            const pet = requireDocument(
                petSnapshot,
                "pet-missing",
                "This pet is no longer listed for adoption."
            );
            if (!isPetAvailableForApplication(pet)) {
                throw workflowConflict(
                    "pet-unavailable",
                    "This pet is no longer available for adoption. The application was not submitted."
                );
            }
            const payload = {
                ...applicationData,
                userId,
                applicantId: userId,
                petId,
                petName: pet.name,
                petType: pet.type,
                petBreed: pet.breed,
                status: "pending",
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            };
            if (pet.lifecycleLocked === false) {
                transaction.update(petRef, {
                    lifecycleLocked: true,
                    updatedAt: serverTimestamp()
                });
            }
            transaction.set(applicationRef, payload);
            return { id: applicationId, pet: { id: petId, ...pet }, application: payload };
        });
    } catch (error) {
        // Firestore evaluates a set against an existing deterministic document
        // as an update, which the application rules reject. Resolve that race
        // to a useful duplicate message without allowing reads of missing docs.
        try {
            const existingApplication = await getDoc(applicationRef);
            if (existingApplication.exists()) {
                throw workflowConflict(
                    "application-exists",
                    "You already submitted an application for this pet."
                );
            }
        } catch (lookupError) {
            if (lookupError?.workflowCode === "application-exists") throw lookupError;
        }
        throw error;
    }
}

function appointmentSlotId(appointment) {
    if (Number.isInteger(appointment?.slotKey)) return String(appointment.slotKey);
    return appointment?.slotId || null;
}

export async function approveApplicationAtomically(db, applicationId, adminId) {
    if (!adminId) throw workflowConflict("admin-missing", "The administrator identity is unavailable.");
    const applicationRef = doc(db, "applications", applicationId);
    const routingSnapshot = await getDoc(applicationRef);
    const routingApplication = requireDocument(
        routingSnapshot,
        "application-missing",
        "This application no longer exists."
    );
    if (!routingApplication.petId) {
        throw workflowConflict("application-invalid", "This application has no linked pet.");
    }

    // The browser SDK cannot execute a query inside a transaction. Resolve the
    // candidate set first, then re-read every candidate transactionally.
    const [applicationsSnapshot, appointmentsSnapshot] = await Promise.all([
        getDocs(query(collection(db, "applications"), where("petId", "==", routingApplication.petId))),
        getDocs(query(collection(db, "appointments"), where("petId", "==", routingApplication.petId)))
    ]);
    if (applicationsSnapshot.size > 440 || appointmentsSnapshot.size > 440) {
        throw workflowConflict("too-many-applications", "Too many competing applications exist for one atomic approval.");
    }

    const candidateRefs = applicationsSnapshot.docs
        .filter((snapshot) => snapshot.id !== applicationId)
        .map((snapshot) => snapshot.ref);
    const petRef = doc(db, "pets", routingApplication.petId);
    const adoptionRef = doc(db, "adoptions", applicationId);
    const competingAppointmentRefs = [...new Map([
        ...candidateRefs.map((reference) => {
            const canonicalId = `${reference.id}_visit`;
            return [canonicalId, doc(db, "appointments", canonicalId)];
        }),
        ...appointmentsSnapshot.docs
            .filter((snapshot) => snapshot.data().applicationId !== applicationId)
            .map((snapshot) => [snapshot.id, snapshot.ref])
    ]).values()];

    return runTransaction(db, async (transaction) => {
        const [applicationSnapshot, petSnapshot, adoptionSnapshot, ...candidateSnapshots] = await Promise.all([
            transaction.get(applicationRef),
            transaction.get(petRef),
            transaction.get(adoptionRef),
            ...candidateRefs.map((reference) => transaction.get(reference))
        ]);
        const application = requireDocument(
            applicationSnapshot,
            "application-missing",
            "This application no longer exists."
        );
        const pet = requireDocument(
            petSnapshot,
            "pet-missing",
            "The linked pet no longer exists."
        );
        const adopterId = application.userId || application.applicantId;

        if (normalizedStatus(application.status) !== "visit completed") {
            throw workflowConflict("application-stale", "This application is no longer ready for approval.");
        }
        if (application.petId !== petRef.id || !adopterId) {
            throw workflowConflict("application-invalid", "The application's pet or adopter identity is invalid.");
        }
        if (normalizedStatus(pet.status) !== "available"
            || !["", "available"].includes(normalizedStatus(pet.adoptionStatus))) {
            throw workflowConflict("pet-unavailable", "This pet is no longer available. Another admin may have acted first.");
        }
        if (pet.activeAdoptionId) {
            throw workflowConflict("pet-reserved", "This pet already has an active adoption workflow.");
        }
        if (adoptionSnapshot.exists()) {
            throw workflowConflict("adoption-exists", "An adoption record already exists for this application.");
        }

        const competingApplications = candidateSnapshots
            .filter((snapshot) => snapshot.exists())
            .map((snapshot) => ({ id: snapshot.id, ref: snapshot.ref, data: snapshot.data() }))
            .filter((candidate) => ACTIVE_APPLICATION_STATUSES.has(normalizedStatus(candidate.data.status)));
        const competingApplicationIds = new Set(competingApplications.map((candidate) => candidate.id));
        const competingAppointmentSnapshots = await Promise.all(
            competingAppointmentRefs.map((reference) => transaction.get(reference))
        );
        const appointmentsToCancel = competingAppointmentSnapshots
            .filter((snapshot) => snapshot.exists())
            .map((snapshot) => ({ id: snapshot.id, ref: snapshot.ref, data: snapshot.data() }))
            .filter((appointment) => competingApplicationIds.has(appointment.data.applicationId))
            .filter((appointment) => ["scheduled", "reschedule requested", "cancel requested"].includes(normalizedStatus(appointment.data.status)));
        const slotRefs = [...new Map(appointmentsToCancel
            .map((appointment) => appointmentSlotId(appointment.data))
            .filter(Boolean)
            .map((slotId) => [slotId, doc(db, "visitSlots", slotId)])
        ).values()];
        const slotSnapshots = await Promise.all(slotRefs.map((reference) => transaction.get(reference)));
        appointmentsToCancel.forEach((appointment) => {
            const slotId = appointmentSlotId(appointment.data);
            const slot = slotSnapshots.find((snapshot) => snapshot.id === slotId);
            if (!slotId || !slot?.exists()
                || slot.data().appointmentId !== appointment.id
                || slot.data().applicationId !== appointment.data.applicationId) {
                throw workflowConflict(
                    "visit-slot-inconsistent",
                    "A competing visit no longer owns its expected schedule slot. Refresh and try the approval again."
                );
            }
        });

        transaction.update(applicationRef, {
            status: "approved",
            updatedAt: serverTimestamp()
        });
        transaction.update(petRef, {
            status: "reserved",
            adoptionStatus: "reserved",
            activeAdoptionId: applicationId,
            reservedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        transaction.set(adoptionRef, {
            applicationId,
            petId: application.petId,
            adopterId,
            approvalDate: serverTimestamp(),
            handoverDate: null,
            status: "pending_handover",
            completedAt: null,
            completedBy: null,
            cancelledAt: null,
            cancelledBy: null,
            cancellationReason: "",
            updatedAt: serverTimestamp()
        });
        competingApplications.forEach((candidate) => {
            const activeAppointment = appointmentsToCancel.find((appointment) => appointment.data.applicationId === candidate.id);
            const updates = {
                status: "rejected",
                closedReason: "Another application for this pet was approved.",
                rejectionReason: "Another applicant was selected for this pet.",
                rejectedAt: serverTimestamp(),
                rejectedBy: adminId,
                updatedAt: serverTimestamp()
            };
            if (activeAppointment) updates.activeAppointmentId = activeAppointment.id;
            transaction.update(candidate.ref, updates);
        });
        appointmentsToCancel.forEach((appointment) => {
            const updates = {
                status: "cancelled",
                cancelledAt: serverTimestamp(),
                cancelledBy: adminId,
                cancellationReason: "Pet reserved for another applicant.",
                updatedAt: serverTimestamp()
            };
            if (appointment.data.requestStatus === "pending") {
                updates.requestStatus = "closed";
                updates.requestResolvedAt = serverTimestamp();
            }
            transaction.update(appointment.ref, updates);
        });
        slotSnapshots.forEach((snapshot) => {
            if (snapshot.exists() && appointmentsToCancel.some((appointment) => appointment.id === snapshot.data().appointmentId)) {
                transaction.delete(snapshot.ref);
            }
        });

        return {
            application: { id: applicationId, ...application },
            competingApplications: competingApplications.map((candidate) => ({
                ...candidate,
                appointmentCancelled: appointmentsToCancel.some(
                    (appointment) => appointment.data.applicationId === candidate.id
                )
            }))
        };
    });
}

export async function scheduleHandoverAtomically(db, applicationId, handoverDate) {
    const adoptionRef = doc(db, "adoptions", applicationId);
    return runTransaction(db, async (transaction) => {
        const adoptionSnapshot = await transaction.get(adoptionRef);
        const adoption = requireDocument(adoptionSnapshot, "adoption-missing", "The adoption record no longer exists.");
        if (normalizedStatus(adoption.status) !== "pending_handover") {
            throw workflowConflict("adoption-stale", "This adoption is no longer pending handover.");
        }
        if (!(handoverDate instanceof Date) || handoverDate.getTime() <= Date.now()) {
            throw workflowConflict("invalid-handover-time", "Choose a valid future handover date and time.");
        }
        transaction.update(adoptionRef, {
            handoverDate,
            updatedAt: serverTimestamp()
        });
        return adoption;
    });
}

export async function rejectApplicationAtomically(db, applicationId, adminId, rejectionReason) {
    if (!adminId) throw workflowConflict("admin-missing", "The administrator identity is unavailable.");
    const reason = normalizedDecisionReason(rejectionReason, "rejection-reason");
    const applicationRef = doc(db, "applications", applicationId);
    const appointmentsSnapshot = await getDocs(query(
        collection(db, "appointments"),
        where("applicationId", "==", applicationId)
    ));
    const appointmentRefs = appointmentsSnapshot.docs.map((snapshot) => snapshot.ref);

    return runTransaction(db, async (transaction) => {
        const [applicationSnapshot, ...appointmentSnapshots] = await Promise.all([
            transaction.get(applicationRef),
            ...appointmentRefs.map((reference) => transaction.get(reference))
        ]);
        const application = requireDocument(applicationSnapshot, "application-missing", "This application no longer exists.");
        const status = normalizedStatus(application.status);
        if (!WITHDRAWABLE_APPLICATION_STATUSES.has(status)) {
            throw workflowConflict(
                "application-stale",
                status === "approved"
                    ? "This application is already approved. Use the adoption cancellation workflow instead."
                    : "This application can no longer be rejected because its status has changed."
            );
        }

        const activeAppointment = appointmentSnapshots
            .filter((snapshot) => snapshot.exists())
            .map((snapshot) => ({ id: snapshot.id, ref: snapshot.ref, data: snapshot.data() }))
            .find((appointment) => ["scheduled", "reschedule requested", "cancel requested"].includes(normalizedStatus(appointment.data.status)));
        const activeSlotId = appointmentSlotId(activeAppointment?.data);
        const slotRef = activeSlotId
            ? doc(db, "visitSlots", activeSlotId)
            : null;
        const slotSnapshot = slotRef ? await transaction.get(slotRef) : null;
        if (status === "visit scheduled"
            && (!activeAppointment || (slotRef && !slotSnapshot?.exists()))) {
            throw workflowConflict("visit-inconsistent", "The scheduled visit is missing its appointment or schedule lock.");
        }

        const applicationUpdates = {
            status: "rejected",
            rejectionReason: reason,
            rejectedAt: serverTimestamp(),
            rejectedBy: adminId,
            updatedAt: serverTimestamp()
        };
        if (activeAppointment) applicationUpdates.activeAppointmentId = activeAppointment.id;
        transaction.update(applicationRef, applicationUpdates);
        if (activeAppointment) {
            const appointmentUpdates = {
                status: "cancelled",
                updatedAt: serverTimestamp()
            };
            if (activeAppointment.data.requestStatus === "pending") {
                appointmentUpdates.requestStatus = "closed";
                appointmentUpdates.requestResolvedAt = serverTimestamp();
            }
            transaction.update(activeAppointment.ref, appointmentUpdates);
            if (slotRef) transaction.delete(slotRef);
        }
        return { ...application, rejectionReason: reason, rejectedBy: adminId };
    });
}

export async function completeAdoptionAtomically(db, applicationId, adminId) {
    const adoptionRef = doc(db, "adoptions", applicationId);
    return runTransaction(db, async (transaction) => {
        const adoptionSnapshot = await transaction.get(adoptionRef);
        const adoption = requireDocument(adoptionSnapshot, "adoption-missing", "The adoption record no longer exists.");
        const petRef = doc(db, "pets", adoption.petId);
        const applicationRef = doc(db, "applications", adoption.applicationId);
        const [petSnapshot, applicationSnapshot] = await Promise.all([
            transaction.get(petRef),
            transaction.get(applicationRef)
        ]);
        const pet = requireDocument(petSnapshot, "pet-missing", "The linked pet no longer exists.");
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");

        if (normalizedStatus(adoption.status) !== "pending_handover") {
            throw workflowConflict("adoption-stale", "This adoption has already been completed or cancelled.");
        }
        if (!adoption.handoverDate || adoption.handoverDate.toMillis() > Date.now()) {
            throw workflowConflict("handover-not-reached", "The scheduled handover time has not been reached.");
        }
        if (normalizedStatus(application.status) !== "approved") {
            throw workflowConflict("application-stale", "The linked application is no longer approved.");
        }
        if (normalizedStatus(pet.status) !== "reserved" || pet.activeAdoptionId !== applicationId) {
            throw workflowConflict("pet-stale", "The pet is no longer reserved for this adoption.");
        }

        transaction.update(adoptionRef, {
            status: "completed",
            completedAt: serverTimestamp(),
            completedBy: adminId,
            updatedAt: serverTimestamp()
        });
        transaction.update(petRef, {
            status: "adopted",
            adoptionStatus: "adopted",
            adoptedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        return adoption;
    });
}

export async function cancelAdoptionAtomically(db, applicationId, adminId, cancellationReason) {
    const adoptionRef = doc(db, "adoptions", applicationId);
    const reason = normalizedDecisionReason(cancellationReason, "cancellation-reason");
    return runTransaction(db, async (transaction) => {
        const adoptionSnapshot = await transaction.get(adoptionRef);
        const adoption = requireDocument(adoptionSnapshot, "adoption-missing", "The adoption record no longer exists.");
        const petRef = doc(db, "pets", adoption.petId);
        const applicationRef = doc(db, "applications", adoption.applicationId);
        const [petSnapshot, applicationSnapshot] = await Promise.all([
            transaction.get(petRef),
            transaction.get(applicationRef)
        ]);
        const pet = requireDocument(petSnapshot, "pet-missing", "The linked pet no longer exists.");
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");

        if (normalizedStatus(adoption.status) !== "pending_handover") {
            throw workflowConflict("adoption-stale", "This adoption has already been completed or cancelled.");
        }
        if (normalizedStatus(application.status) !== "approved") {
            throw workflowConflict("application-stale", "The linked application is no longer approved.");
        }
        if (normalizedStatus(pet.status) !== "reserved" || pet.activeAdoptionId !== applicationId) {
            throw workflowConflict("pet-stale", "The pet is no longer reserved for this adoption.");
        }

        transaction.update(adoptionRef, {
            status: "cancelled",
            cancelledAt: serverTimestamp(),
            cancelledBy: adminId,
            cancellationReason: reason,
            updatedAt: serverTimestamp()
        });
        transaction.update(applicationRef, {
            status: "cancelled",
            closedReason: "Approved adoption cancelled before handover.",
            updatedAt: serverTimestamp()
        });
        transaction.update(petRef, {
            status: "available",
            adoptionStatus: "available",
            activeAdoptionId: null,
            reservedAt: null,
            updatedAt: serverTimestamp()
        });
        return { ...adoption, status: "cancelled", cancellationReason: reason };
    });
}

export async function withdrawApplicationAtomically(db, applicationId, userId, withdrawalReason = "") {
    const applicationRef = doc(db, "applications", applicationId);
    const appointmentId = `${applicationId}_visit`;
    const reason = String(withdrawalReason || "").trim().slice(0, 500);

    return runTransaction(db, async (transaction) => {
        const applicationSnapshot = await transaction.get(applicationRef);
        const application = requireDocument(
            applicationSnapshot,
            "application-missing",
            "This application no longer exists."
        );
        const status = normalizedStatus(application.status);

        if (application.userId !== userId || application.applicantId !== userId) {
            throw workflowConflict("application-forbidden", "You can only withdraw your own application.");
        }
        if (status === "withdrawn") {
            throw workflowConflict("application-withdrawn", "This application has already been withdrawn.");
        }
        if (status === "approved") {
            throw workflowConflict(
                "application-approved",
                "This application has already been approved. Contact the shelter if you need to cancel before handover."
            );
        }
        if (!WITHDRAWABLE_APPLICATION_STATUSES.has(status)) {
            throw workflowConflict(
                "application-stale",
                "This application can no longer be withdrawn because its status has changed."
            );
        }

        const shouldReadAppointment = Boolean(application.activeAppointmentId)
            || ["visit scheduled", "visit completed"].includes(status);
        const linkedAppointmentId = typeof application.activeAppointmentId === "string"
            && application.activeAppointmentId
            ? application.activeAppointmentId
            : appointmentId;
        const appointmentRef = doc(db, "appointments", linkedAppointmentId);
        const appointmentSnapshot = shouldReadAppointment
            ? await transaction.get(appointmentRef)
            : null;
        const appointment = appointmentSnapshot?.exists() ? appointmentSnapshot.data() : null;
        const appointmentStatus = normalizedStatus(appointment?.status);
        const activeAppointment = appointment
            && ["scheduled", "reschedule requested", "cancel requested"].includes(appointmentStatus);
        if (appointment
            && (appointment.applicationId !== applicationId || appointment.userId !== userId)) {
            throw workflowConflict("visit-inconsistent", "The linked visit does not belong to this application.");
        }
        if (status === "visit scheduled" && !activeAppointment) {
            throw workflowConflict("visit-inconsistent", "The scheduled visit record is missing or no longer active.");
        }
        if (status === "visit completed"
            && (!appointment || appointmentStatus !== "completed")) {
            throw workflowConflict("visit-inconsistent", "The completed visit record is missing or inconsistent.");
        }

        transaction.update(applicationRef, {
            status: "withdrawn",
            withdrawnAt: serverTimestamp(),
            withdrawalReason: reason,
            updatedAt: serverTimestamp()
        });

        if (activeAppointment) {
            const appointmentUpdates = {
                status: "cancelled",
                updatedAt: serverTimestamp()
            };
            if (["reschedule requested", "cancel requested"].includes(appointmentStatus)) {
                appointmentUpdates.requestStatus = "closed";
                appointmentUpdates.requestResolvedAt = serverTimestamp();
            }
            transaction.update(appointmentRef, appointmentUpdates);

            const slotId = appointmentSlotId(appointment);
            if (slotId) transaction.delete(doc(db, "visitSlots", slotId));
        }

        return {
            application: { id: applicationId, ...application },
            appointmentCancelled: Boolean(activeAppointment),
            withdrawalReason: reason
        };
    });
}

function slotPayload(appointmentId, applicationId, scheduledAt, slotKey = visitSlotKey(scheduledAt)) {
    return {
        appointmentId,
        applicationId,
        slotKey,
        scheduledAt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    };
}

export async function scheduleVisitAtomically(db, applicationId, appointmentData) {
    const applicationRef = doc(db, "applications", applicationId);
    const appointmentId = `${applicationId}_visit`;
    const appointmentRef = doc(db, "appointments", appointmentId);
    const slotKey = visitSlotKey(appointmentData.scheduledAt);
    const slotId = visitSlotId(appointmentData.scheduledAt);
    const slotRef = doc(db, "visitSlots", slotId);

    return runTransaction(db, async (transaction) => {
        const [applicationSnapshot, appointmentSnapshot, slotSnapshot] = await Promise.all([
            transaction.get(applicationRef),
            transaction.get(appointmentRef),
            transaction.get(slotRef)
        ]);
        const application = requireDocument(applicationSnapshot, "application-missing", "This application no longer exists.");
        const status = normalizedStatus(application.status);

        if (status === "visit scheduled"
            && appointmentSnapshot.exists()
            && normalizedStatus(appointmentSnapshot.data().status) === "scheduled"
            && sameInstant(appointmentSnapshot.data().scheduledAt, appointmentData.scheduledAt)
            && appointmentSnapshot.data().slotId === slotId
            && appointmentSnapshot.data().slotKey === slotKey
            && slotSnapshot.exists()
            && slotSnapshot.data().appointmentId === appointmentId
            && slotSnapshot.data().slotKey === slotKey) {
            return { created: false, appointmentId, appointment: appointmentSnapshot.data() };
        }
        if (!["reviewing", "under review"].includes(status)) {
            throw workflowConflict("application-stale", "This application is no longer eligible for visit scheduling.");
        }
        if (appointmentSnapshot.exists()
            && !["cancelled", "completed"].includes(normalizedStatus(appointmentSnapshot.data().status))) {
            throw workflowConflict("appointment-exists", "This application already has an active visit.");
        }
        if (slotSnapshot.exists() && slotSnapshot.data().appointmentId !== appointmentId) {
            throw workflowConflict("slot-taken", "Another admin booked this time slot. Choose another time.");
        }

        transaction.set(appointmentRef, {
            ...appointmentData,
            applicationId,
            slotId,
            slotKey,
            status: "scheduled",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        transaction.set(slotRef, slotPayload(appointmentId, applicationId, appointmentData.scheduledAt, slotKey));
        transaction.update(applicationRef, {
            status: "visit scheduled",
            visitScheduledAt: appointmentData.scheduledAt,
            activeAppointmentId: appointmentId,
            updatedAt: serverTimestamp()
        });

        return { created: true, appointmentId, appointment: { ...appointmentData, applicationId, slotId, slotKey, status: "scheduled" } };
    });
}

export async function transitionVisitAtomically(db, appointmentId, nextStatus) {
    const appointmentRef = doc(db, "appointments", appointmentId);
    return runTransaction(db, async (transaction) => {
        const appointmentSnapshot = await transaction.get(appointmentRef);
        const appointment = requireDocument(appointmentSnapshot, "appointment-missing", "This visit no longer exists.");
        const applicationRef = doc(db, "applications", appointment.applicationId);
        const currentSlotId = appointmentSlotId(appointment);
        const slotRef = currentSlotId ? doc(db, "visitSlots", currentSlotId) : null;
        const [applicationSnapshot, slotSnapshot] = await Promise.all([
            transaction.get(applicationRef),
            slotRef ? transaction.get(slotRef) : Promise.resolve(null)
        ]);
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");

        if (normalizedStatus(appointment.status) !== "scheduled") {
            throw workflowConflict("appointment-stale", "This visit has already changed. Refresh to see its current status.");
        }
        if (normalizedStatus(application.status) !== "visit scheduled") {
            throw workflowConflict("application-stale", "The linked application is no longer in the scheduled-visit state.");
        }
        if (slotRef && (!slotSnapshot?.exists() || slotSnapshot.data().appointmentId !== appointmentId)) {
            throw workflowConflict("slot-missing", "The visit's schedule lock is missing. Refresh before changing this visit.");
        }
        if (!["completed", "cancelled"].includes(nextStatus)) {
            throw workflowConflict("invalid-transition", "Unsupported visit transition.");
        }

        transaction.update(appointmentRef, {
            status: nextStatus,
            updatedAt: serverTimestamp()
        });
        transaction.update(applicationRef, {
            status: nextStatus === "completed" ? "visit completed" : "reviewing",
            visitCompletedAt: nextStatus === "completed" ? serverTimestamp() : null,
            activeAppointmentId: appointmentId,
            updatedAt: serverTimestamp()
        });
        if (slotRef) transaction.delete(slotRef);
        return appointment;
    });
}

export async function resolveVisitRequestAtomically(db, appointmentId, resolution) {
    const appointmentRef = doc(db, "appointments", appointmentId);
    return runTransaction(db, async (transaction) => {
        const appointmentSnapshot = await transaction.get(appointmentRef);
        const appointment = requireDocument(appointmentSnapshot, "appointment-missing", "This visit no longer exists.");
        const expectedStatus = `${resolution.requestType} requested`;
        if (normalizedStatus(appointment.status) !== expectedStatus
            || appointment.requestType !== resolution.requestType
            || appointment.requestStatus !== "pending") {
            throw workflowConflict("request-stale", "This visit request has already been resolved or changed.");
        }

        const applicationRef = doc(db, "applications", appointment.applicationId);
        const oldSlotId = appointmentSlotId(appointment);
        const oldSlotRef = oldSlotId ? doc(db, "visitSlots", oldSlotId) : null;
        const newSlotKey = resolution.scheduledAt ? visitSlotKey(resolution.scheduledAt) : appointment.slotKey;
        const newSlotId = resolution.scheduledAt ? visitSlotId(resolution.scheduledAt) : oldSlotId;
        const newSlotRef = newSlotId ? doc(db, "visitSlots", newSlotId) : null;
        const references = [applicationRef];
        if (oldSlotRef) references.push(oldSlotRef);
        if (newSlotRef && newSlotRef.path !== oldSlotRef?.path) references.push(newSlotRef);
        const snapshots = await Promise.all(references.map((reference) => transaction.get(reference)));
        const application = requireDocument(snapshots[0], "application-missing", "The linked application no longer exists.");
        const snapshotByPath = new Map(references.map((reference, index) => [reference.path, snapshots[index]]));
        const oldSlotSnapshot = oldSlotRef ? snapshotByPath.get(oldSlotRef.path) : null;
        const newSlotSnapshot = newSlotRef ? snapshotByPath.get(newSlotRef.path) : null;

        if (normalizedStatus(application.status) !== "visit scheduled") {
            throw workflowConflict("application-stale", "The linked application is no longer in the scheduled-visit state.");
        }
        if (oldSlotRef && (!oldSlotSnapshot?.exists() || oldSlotSnapshot.data().appointmentId !== appointmentId)) {
            throw workflowConflict("slot-missing", "The visit's current schedule lock is missing.");
        }
        if (resolution.scheduledAt
            && newSlotSnapshot?.exists()
            && newSlotSnapshot.data().appointmentId !== appointmentId) {
            throw workflowConflict("slot-taken", "Another admin booked the requested time slot.");
        }

        const updates = {
            requestStatus: resolution.decision,
            requestResolvedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        };
        if (resolution.decision === "approved" && resolution.requestType === "cancel") {
            updates.status = "cancelled";
            transaction.update(applicationRef, {
                status: "reviewing",
                visitCompletedAt: null,
                activeAppointmentId: appointmentId,
                updatedAt: serverTimestamp()
            });
            if (oldSlotRef) transaction.delete(oldSlotRef);
        } else if (resolution.decision === "approved" && resolution.requestType === "reschedule") {
            updates.status = "scheduled";
            updates.scheduledAt = resolution.scheduledAt;
            updates.scheduleText = resolution.scheduleText;
            updates.slotId = newSlotId;
            updates.slotKey = newSlotKey;
            transaction.update(applicationRef, {
                visitScheduledAt: resolution.scheduledAt,
                activeAppointmentId: appointmentId,
                updatedAt: serverTimestamp()
            });
            if (newSlotRef.path !== oldSlotRef?.path) {
                if (oldSlotRef) transaction.delete(oldSlotRef);
                transaction.set(newSlotRef, slotPayload(appointmentId, appointment.applicationId, resolution.scheduledAt, newSlotKey));
            } else {
                transaction.update(newSlotRef, { updatedAt: serverTimestamp() });
            }
        } else {
            updates.status = "scheduled";
            transaction.update(applicationRef, {
                activeAppointmentId: appointmentId,
                updatedAt: serverTimestamp()
            });
        }

        transaction.update(appointmentRef, updates);
        return appointment;
    });
}
