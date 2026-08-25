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
import {
    canTransitionAdoptionStatus,
    canTransitionApplicationStatus,
    canTransitionAppointmentStatus,
    canTransitionHandoverStatus,
    canTransitionPetStatus
} from "./status-transitions.mjs";

const ACTIVE_APPLICATION_STATUSES = new Set([
    "pending",
    "reviewing",
    "under review",
    "home_visit_scheduled",
    "home_visit_completed",
    "visit scheduled",
    "visit completed"
]);

const WITHDRAWABLE_APPLICATION_STATUSES = new Set([
    "pending",
    "reviewing",
    "under review",
    "home_visit_scheduled",
    "home_visit_completed",
    "visit scheduled",
    "visit completed"
]);

const ACTIVE_APPOINTMENT_STATUSES = new Set([
    "proposed",
    "scheduled",
    "reschedule_requested",
    "reschedule requested",
    "cancel_requested",
    "cancel requested"
]);

function normalizedStatus(value, fallback = "") {
    return String(value || fallback).trim().toLowerCase();
}

function canonicalApplicationStatus(value) {
    const status = normalizedStatus(value);
    if (status === "under review") return "reviewing";
    if (status === "visit scheduled") return "home_visit_scheduled";
    if (status === "visit completed") return "home_visit_completed";
    return status;
}

function canonicalAppointmentStatus(value) {
    return normalizedStatus(value).replaceAll(" ", "_");
}

function workflowConflict(code, message) {
    const error = new Error(message);
    error.name = "WorkflowConflictError";
    error.workflowCode = code;
    return error;
}

function requireStatusTransition(kind, from, to, guard) {
    if (!guard(from, to)) {
        throw workflowConflict(
            `${kind}-transition-stale`,
            `The ${kind} status changed and can no longer move from ${String(from || "unknown")} to ${String(to)}. Refresh and try again.`
        );
    }
}

function normalizedDecisionReason(value, label = "reason", maxLength = 500) {
    const reason = String(value || "").trim();
    if (!reason) {
        throw workflowConflict(`missing-${label}`, `Enter a ${label.replaceAll("-", " ")} before continuing.`);
    }
    if (reason.length > maxLength) {
        throw workflowConflict(`${label}-too-long`, `Keep the ${label.replaceAll("-", " ")} to ${maxLength} characters or fewer.`);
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

export async function markApplicationReviewingAtomically(db, applicationId, adminId) {
    if (!adminId) throw workflowConflict("admin-missing", "The administrator identity is unavailable.");
    const applicationRef = doc(db, "applications", applicationId);
    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(applicationRef);
        const application = requireDocument(snapshot, "application-missing", "This application no longer exists.");
        requireStatusTransition("application", application.status, "reviewing", canTransitionApplicationStatus);
        transaction.update(applicationRef, { status: "reviewing", updatedAt: serverTimestamp() });
        return application;
    });
}

function requireEditablePetListingTransition(pet, nextStatus) {
    if (["reserved", "adopted"].includes(normalizedStatus(pet.status))) {
        throw workflowConflict("pet-workflow-managed", "This animal entered the adoption workflow. Refresh before editing its public listing.");
    }
    requireStatusTransition("pet", pet.status, nextStatus, canTransitionPetStatus);
}

export async function updatePetListingStatusAtomically(db, petId, nextStatus, adminId) {
    if (!adminId) throw workflowConflict("admin-missing", "The administrator identity is unavailable.");
    const petRef = doc(db, "pets", petId);
    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(petRef);
        const pet = requireDocument(snapshot, "pet-missing", "This animal no longer exists.");
        requireEditablePetListingTransition(pet, nextStatus);
        transaction.update(petRef, {
            status: nextStatus,
            adoptionStatus: nextStatus,
            updatedAt: serverTimestamp()
        });
        return pet;
    });
}

export async function updatePetProfileAtomically(db, petId, privateProfile, publicListing, adminId) {
    if (!adminId) throw workflowConflict("admin-missing", "The administrator identity is unavailable.");
    const petRef = doc(db, "pets", petId);
    const profileRef = doc(db, "petProfiles", petId);
    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(petRef);
        const pet = requireDocument(snapshot, "pet-missing", "This animal no longer exists.");
        requireEditablePetListingTransition(pet, publicListing.status);
        transaction.set(profileRef, privateProfile);
        transaction.set(petRef, {
            ...publicListing,
            adoptionStatus: publicListing.status,
            activeAdoptionId: pet.activeAdoptionId || null,
            reservedAt: pet.reservedAt || null,
            adoptedAt: pet.adoptedAt || null,
            lifecycleLocked: pet.lifecycleLocked === false ? false : true,
            createdAt: pet.createdAt || publicListing.createdAt
        });
        return pet;
    });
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
    const approvalAppointmentId = routingApplication.activeAppointmentId || `${applicationId}_visit`;
    const approvalAppointmentRef = doc(db, "appointments", approvalAppointmentId);
    const approvalEvaluationRef = doc(db, "homeEvaluations", approvalAppointmentId);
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
        const [applicationSnapshot, petSnapshot, adoptionSnapshot, approvalAppointmentSnapshot, approvalEvaluationSnapshot, ...candidateSnapshots] = await Promise.all([
            transaction.get(applicationRef),
            transaction.get(petRef),
            transaction.get(adoptionRef),
            transaction.get(approvalAppointmentRef),
            transaction.get(approvalEvaluationRef),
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

        const approvalAppointment = requireDocument(
            approvalAppointmentSnapshot,
            "home-evaluation-missing",
            "Complete the Home Evaluation and mark the applicant Suitable before approving this application."
        );
        const approvalEvaluation = approvalEvaluationSnapshot.exists()
            ? approvalEvaluationSnapshot.data()
            : approvalAppointment;

        if (canonicalApplicationStatus(application.status) !== "home_visit_completed") {
            throw workflowConflict("application-stale", "Complete the Home Evaluation and mark the applicant Suitable before approving this application.");
        }
        if (application.activeAppointmentId !== approvalAppointmentId
            || approvalAppointment.applicationId !== applicationId
            || canonicalAppointmentStatus(approvalAppointment.status) !== "completed"
            || (approvalEvaluation.applicationId && approvalEvaluation.applicationId !== applicationId)
            || (approvalEvaluation.appointmentId && approvalEvaluation.appointmentId !== approvalAppointmentId)
            || normalizedStatus(approvalEvaluation.evaluationResult) !== "suitable"
            || !approvalEvaluation.evaluatedAt
            || !approvalEvaluation.evaluatedBy) {
            throw workflowConflict("home-evaluation-incomplete", "Complete the Home Evaluation and mark the applicant Suitable before approving this application.");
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
            .filter((appointment) => ACTIVE_APPOINTMENT_STATUSES.has(normalizedStatus(appointment.data.status)));
        const slotLockedAppointments = appointmentsToCancel.filter((appointment) =>
            ["proposed", "scheduled"].includes(canonicalAppointmentStatus(appointment.data.status))
        );
        const slotRefs = [...new Map(slotLockedAppointments
            .map((appointment) => appointmentSlotId(appointment.data))
            .filter(Boolean)
            .map((slotId) => [slotId, doc(db, "visitSlots", slotId)])
        ).values()];
        const slotSnapshots = await Promise.all(slotRefs.map((reference) => transaction.get(reference)));
        slotLockedAppointments.forEach((appointment) => {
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

        requireStatusTransition("application", application.status, "approved", canTransitionApplicationStatus);
        requireStatusTransition("pet", pet.status, "reserved", canTransitionPetStatus);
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
            handoverStatus: "not_scheduled",
            handoverProposedAt: null,
            handoverProposedBy: null,
            handoverScheduledAt: null,
            handoverConfirmedAt: null,
            handoverLocation: "",
            handoverInstructions: "",
            handoverRescheduleRequestedAt: null,
            handoverRescheduleNotes: "",
            handoverReplacementAvailability: [],
            handoverCompletedAt: null,
            status: "pending_handover",
            completedAt: null,
            completedBy: null,
            cancelledAt: null,
            cancelledBy: null,
            cancellationReason: "",
            updatedAt: serverTimestamp()
        });
        competingApplications.forEach((candidate) => {
            requireStatusTransition("application", candidate.data.status, "rejected", canTransitionApplicationStatus);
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
            requireStatusTransition("appointment", appointment.data.status, "cancelled", canTransitionAppointmentStatus);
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
            if (snapshot.exists() && slotLockedAppointments.some((appointment) => appointment.id === snapshot.data().appointmentId)) {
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

export async function scheduleHandoverAtomically(db, applicationId, adminId, handoverDate, handoverLocation, handoverInstructions = "") {
    if (!adminId) throw workflowConflict("admin-missing", "The administrator identity is unavailable.");
    const location = String(handoverLocation || "").trim();
    const instructions = String(handoverInstructions || "").trim();
    if (!location || location.length > 500) {
        throw workflowConflict("invalid-handover-location", "Enter a handover location of 500 characters or fewer.");
    }
    if (instructions.length > 1000) {
        throw workflowConflict("handover-instructions-too-long", "Keep handover instructions to 1,000 characters or fewer.");
    }
    const adoptionRef = doc(db, "adoptions", applicationId);
    return runTransaction(db, async (transaction) => {
        const adoptionSnapshot = await transaction.get(adoptionRef);
        const adoption = requireDocument(adoptionSnapshot, "adoption-missing", "The adoption record no longer exists.");
        if (!adoption.applicationId || !adoption.petId) {
            throw workflowConflict("handover-relationship-stale", "The adoption links changed. Refresh before proposing a handover.");
        }
        const applicationRef = doc(db, "applications", adoption.applicationId || applicationId);
        const petRef = doc(db, "pets", adoption.petId);
        const [applicationSnapshot, petSnapshot] = await Promise.all([
            transaction.get(applicationRef),
            transaction.get(petRef)
        ]);
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");
        const pet = requireDocument(petSnapshot, "pet-missing", "The linked pet no longer exists.");
        const applicationAdopterId = application.userId || application.applicantId;
        if (normalizedStatus(adoption.status) !== "pending_handover") {
            throw workflowConflict("adoption-stale", "This adoption is no longer pending handover.");
        }
        if (adoption.applicationId !== applicationId
            || application.petId !== adoption.petId
            || !applicationAdopterId
            || applicationAdopterId !== adoption.adopterId
            || canonicalApplicationStatus(application.status) !== "approved"
            || normalizedStatus(pet.status) !== "reserved"
            || pet.activeAdoptionId !== applicationId) {
            throw workflowConflict("handover-relationship-stale", "The application, adoption, or pet changed. Refresh before proposing a handover.");
        }
        if (!(handoverDate instanceof Date) || handoverDate.getTime() <= Date.now()) {
            throw workflowConflict("invalid-handover-time", "Choose a valid future handover date and time.");
        }
        const handoverStatus = normalizedStatus(adoption.handoverStatus, "not_scheduled");
        if (!["not_scheduled", "reschedule_requested"].includes(handoverStatus)) {
            throw workflowConflict("handover-stale", "This handover changed after the page loaded. Refresh before proposing another time.");
        }
        requireStatusTransition("handover", adoption.handoverStatus || "not_scheduled", "proposed", canTransitionHandoverStatus);
        transaction.update(adoptionRef, {
            handoverDate,
            handoverStatus: "proposed",
            handoverProposedAt: serverTimestamp(),
            handoverProposedBy: adminId,
            handoverScheduledAt: handoverDate,
            handoverConfirmedAt: null,
            handoverLocation: location,
            handoverInstructions: instructions,
            updatedAt: serverTimestamp()
        });
        return { ...adoption, handoverDate, handoverLocation: location, handoverInstructions: instructions };
    });
}

export async function confirmHandoverAtomically(db, adoptionId, userId) {
    if (!userId) throw workflowConflict("user-missing", "Your account identity is unavailable.");
    const adoptionRef = doc(db, "adoptions", adoptionId);
    return runTransaction(db, async (transaction) => {
        const adoptionSnapshot = await transaction.get(adoptionRef);
        const adoption = requireDocument(adoptionSnapshot, "adoption-missing", "The adoption record no longer exists.");
        if (adoption.adopterId !== userId) {
            throw workflowConflict("handover-owner-mismatch", "You cannot confirm another adopter's handover.");
        }
        if (normalizedStatus(adoption.status) !== "pending_handover"
            || normalizedStatus(adoption.handoverStatus) !== "proposed") {
            throw workflowConflict("handover-stale", "This handover proposal is no longer awaiting confirmation.");
        }
        const scheduledAt = adoption.handoverScheduledAt || adoption.handoverDate;
        if (!scheduledAt || scheduledAt.toMillis() <= Date.now()) {
            throw workflowConflict("handover-time-passed", "This handover proposal has already passed. Request help from HALAS.");
        }
        requireStatusTransition("handover", adoption.handoverStatus, "scheduled", canTransitionHandoverStatus);
        transaction.update(adoptionRef, {
            handoverStatus: "scheduled",
            handoverConfirmedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        return adoption;
    });
}

export async function requestHandoverRescheduleAtomically(db, adoptionId, userId, availabilityOptions, requestNotes = "") {
    if (!userId) throw workflowConflict("user-missing", "Your account identity is unavailable.");
    const replacementAvailability = validatedHandoverReplacementAvailabilityOptions(availabilityOptions);
    const notes = String(requestNotes || "").trim();
    if (notes.length > 500) {
        throw workflowConflict("handover-reschedule-notes-too-long", "Keep handover reschedule notes to 500 characters or fewer.");
    }
    const adoptionRef = doc(db, "adoptions", adoptionId);
    return runTransaction(db, async (transaction) => {
        const adoptionSnapshot = await transaction.get(adoptionRef);
        const adoption = requireDocument(adoptionSnapshot, "adoption-missing", "The adoption record no longer exists.");
        if (adoption.adopterId !== userId) {
            throw workflowConflict("handover-owner-mismatch", "You cannot change another adopter's handover.");
        }
        if (normalizedStatus(adoption.status) !== "pending_handover"
            || normalizedStatus(adoption.handoverStatus) !== "proposed") {
            throw workflowConflict("handover-stale", "This handover proposal is no longer available for rescheduling.");
        }
        requireStatusTransition("handover", adoption.handoverStatus, "reschedule_requested", canTransitionHandoverStatus);
        transaction.update(adoptionRef, {
            handoverStatus: "reschedule_requested",
            handoverRescheduleRequestedAt: serverTimestamp(),
            handoverRescheduleNotes: notes,
            handoverReplacementAvailability: replacementAvailability,
            updatedAt: serverTimestamp()
        });
        return adoption;
    });
}

export async function rejectApplicationAtomically(db, applicationId, adminId, rejectionReason) {
    if (!adminId) throw workflowConflict("admin-missing", "The administrator identity is unavailable.");
    const reason = normalizedDecisionReason(rejectionReason, "rejection-reason", 300);
    const applicationRef = doc(db, "applications", applicationId);
    const appointmentsSnapshot = await getDocs(query(
        collection(db, "appointments"),
        where("applicationId", "==", applicationId)
    ));
    const appointmentRefs = [...new Map([
        [`${applicationId}_visit`, doc(db, "appointments", `${applicationId}_visit`)],
        ...appointmentsSnapshot.docs.map((snapshot) => [snapshot.id, snapshot.ref])
    ]).values()];

    return runTransaction(db, async (transaction) => {
        const applicationSnapshot = await transaction.get(applicationRef);
        const application = requireDocument(applicationSnapshot, "application-missing", "This application no longer exists.");
        const linkedAppointmentId = typeof application.activeAppointmentId === "string"
            ? application.activeAppointmentId
            : null;
        const currentAppointmentRefs = [...new Map([
            ...appointmentRefs.map((reference) => [reference.id, reference]),
            ...(linkedAppointmentId
                ? [[linkedAppointmentId, doc(db, "appointments", linkedAppointmentId)]]
                : [])
        ]).values()];
        const appointmentSnapshots = await Promise.all(
            currentAppointmentRefs.map((reference) => transaction.get(reference))
        );
        const status = canonicalApplicationStatus(application.status);
        if (!WITHDRAWABLE_APPLICATION_STATUSES.has(status)) {
            throw workflowConflict(
                "application-stale",
                status === "approved"
                    ? "This application is already approved. Use the adoption cancellation workflow instead."
                    : "This application can no longer be rejected because its status has changed."
            );
        }
        requireStatusTransition("application", application.status, "rejected", canTransitionApplicationStatus);

        const activeAppointments = appointmentSnapshots
            .filter((snapshot) => snapshot.exists())
            .map((snapshot) => ({ id: snapshot.id, ref: snapshot.ref, data: snapshot.data() }))
            .filter((appointment) => ACTIVE_APPOINTMENT_STATUSES.has(normalizedStatus(appointment.data.status)));
        if (activeAppointments.length > 1) {
            throw workflowConflict("visit-inconsistent", "Multiple active Home Visits were found. Refresh and resolve the duplicate schedule before rejecting this application.");
        }
        const activeAppointment = activeAppointments[0] || null;
        const activeSlotId = appointmentSlotId(activeAppointment?.data);
        const slotRef = activeSlotId
            ? doc(db, "visitSlots", activeSlotId)
            : null;
        const slotSnapshot = slotRef ? await transaction.get(slotRef) : null;
        if (status === "home_visit_scheduled"
            && (!activeAppointment || (slotRef && !slotSnapshot?.exists()))) {
            throw workflowConflict("visit-inconsistent", "The scheduled Home Visit is missing its appointment or schedule lock.");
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
            requireStatusTransition("appointment", activeAppointment.data.status, "cancelled", canTransitionAppointmentStatus);
            const appointmentUpdates = {
                status: "cancelled",
                cancelledAt: serverTimestamp(),
                cancelledBy: adminId,
                cancellationReason: `Application rejected: ${reason}`,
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
        const applicationAdopterId = application.userId || application.applicantId;

        if (normalizedStatus(adoption.status) !== "pending_handover") {
            throw workflowConflict("adoption-stale", "This adoption has already been completed or cancelled.");
        }
        if (adoption.applicationId !== applicationId
            || application.petId !== adoption.petId
            || !applicationAdopterId
            || applicationAdopterId !== adoption.adopterId) {
            throw workflowConflict("adoption-relationship-stale", "The application, pet, and adopter links no longer match this adoption.");
        }
        if (!adoption.approvalDate?.toMillis) {
            throw workflowConflict("adoption-record-incomplete", "The adoption record is missing its approved date. Refresh and review the record before completing handover.");
        }
        const handoverScheduledAt = adoption.handoverScheduledAt;
        if (normalizedStatus(adoption.handoverStatus) !== "scheduled") {
            throw workflowConflict("handover-unconfirmed", "The adopter must confirm the handover before completion.");
        }
        if (!adoption.handoverConfirmedAt?.toMillis) {
            throw workflowConflict("handover-unconfirmed", "The adopter must confirm the handover before completion.");
        }
        if (!handoverScheduledAt?.toMillis || handoverScheduledAt.toMillis() > Date.now()) {
            throw workflowConflict("handover-not-reached", "The scheduled handover time has not been reached.");
        }
        if (normalizedStatus(application.status) !== "approved") {
            throw workflowConflict("application-stale", "The linked application is no longer approved.");
        }
        if (normalizedStatus(pet.status) !== "reserved" || pet.activeAdoptionId !== applicationId) {
            throw workflowConflict("pet-stale", "The pet is no longer reserved for this adoption.");
        }
        requireStatusTransition("adoption", adoption.status, "completed", canTransitionAdoptionStatus);
        requireStatusTransition("handover", adoption.handoverStatus, "completed", canTransitionHandoverStatus);
        requireStatusTransition("pet", pet.status, "adopted", canTransitionPetStatus);

        transaction.update(adoptionRef, {
            status: "completed",
            handoverStatus: "completed",
            handoverCompletedAt: serverTimestamp(),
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
        const applicationAdopterId = application.userId || application.applicantId;

        if (normalizedStatus(adoption.status) !== "pending_handover") {
            throw workflowConflict("adoption-stale", "This adoption has already been completed or cancelled.");
        }
        if (adoption.applicationId !== applicationId
            || application.petId !== adoption.petId
            || !applicationAdopterId
            || applicationAdopterId !== adoption.adopterId) {
            throw workflowConflict("adoption-relationship-stale", "The application, pet, and adopter links no longer match this adoption.");
        }
        if (normalizedStatus(application.status) !== "approved") {
            throw workflowConflict("application-stale", "The linked application is no longer approved.");
        }
        if (normalizedStatus(pet.status) !== "reserved" || pet.activeAdoptionId !== applicationId) {
            throw workflowConflict("pet-stale", "The pet is no longer reserved for this adoption.");
        }
        requireStatusTransition("adoption", adoption.status, "cancelled", canTransitionAdoptionStatus);
        requireStatusTransition("application", application.status, "cancelled", canTransitionApplicationStatus);
        requireStatusTransition("pet", pet.status, "available", canTransitionPetStatus);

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
    if (!reason) {
        throw workflowConflict("withdrawal-reason-required", "Please provide a reason for withdrawing your application.");
    }

    return runTransaction(db, async (transaction) => {
        const applicationSnapshot = await transaction.get(applicationRef);
        const application = requireDocument(
            applicationSnapshot,
            "application-missing",
            "This application no longer exists."
        );
        const status = canonicalApplicationStatus(application.status);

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
        requireStatusTransition("application", application.status, "withdrawn", canTransitionApplicationStatus);

        // A completed legacy appointment may contain staff-only assessment fields and
        // is intentionally not adopter-readable. Its trusted application status is
        // sufficient for withdrawal because there is no active visit left to cancel.
        const shouldReadAppointment = status !== "home_visit_completed"
            && (Boolean(application.activeAppointmentId) || status === "home_visit_scheduled");
        const linkedAppointmentId = typeof application.activeAppointmentId === "string"
            && application.activeAppointmentId
            ? application.activeAppointmentId
            : appointmentId;
        const appointmentRef = doc(db, "appointments", linkedAppointmentId);
        const appointmentSnapshot = shouldReadAppointment
            ? await transaction.get(appointmentRef)
            : null;
        const appointment = appointmentSnapshot?.exists() ? appointmentSnapshot.data() : null;
        const appointmentStatus = canonicalAppointmentStatus(appointment?.status);
        const activeAppointment = appointment
            && ["proposed", "scheduled", "reschedule_requested", "cancel_requested"].includes(appointmentStatus);
        if (appointment
            && (appointment.applicationId !== applicationId || appointment.userId !== userId)) {
            throw workflowConflict("visit-inconsistent", "The linked visit does not belong to this application.");
        }
        if (status === "home_visit_scheduled" && !activeAppointment) {
            throw workflowConflict("visit-inconsistent", "The scheduled Home Visit record is missing or no longer active.");
        }
        transaction.update(applicationRef, {
            status: "withdrawn",
            withdrawnAt: serverTimestamp(),
            withdrawalReason: reason,
            updatedAt: serverTimestamp()
        });

        if (activeAppointment) {
            requireStatusTransition("appointment", appointment.status, "cancelled", canTransitionAppointmentStatus);
            const appointmentUpdates = {
                status: "cancelled",
                cancelledAt: serverTimestamp(),
                cancelledBy: userId,
                cancellationReason: "Application withdrawn by adopter.",
                updatedAt: serverTimestamp()
            };
            if (["reschedule_requested", "cancel_requested"].includes(appointmentStatus)) {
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

function validatedAvailabilityOptions(options) {
    if (!Array.isArray(options) || options.length < 2 || options.length > 3) {
        throw workflowConflict("availability-options-invalid", "Provide two or three current Home Visit availability options.");
    }
    return options.map((option) => {
        const date = String(option?.date || "").trim();
        const availableFrom = String(option?.availableFrom || "").trim();
        const availableUntil = String(option?.availableUntil || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
            || !/^\d{2}:\d{2}$/.test(availableFrom)
            || !/^\d{2}:\d{2}$/.test(availableUntil)
            || availableFrom >= availableUntil) {
            throw workflowConflict("availability-option-invalid", "Each availability option needs a valid date and time range.");
        }
        return { date, availableFrom, availableUntil };
    });
}

function validatedReplacementAvailabilityOptions(options) {
    if (!Array.isArray(options) || options.length < 1 || options.length > 2) {
        throw workflowConflict("replacement-availability-invalid", "Provide one or two future replacement availability options.");
    }
    const normalized = options.map((option) => {
        const date = String(option?.date || "").trim();
        const availableFrom = String(option?.availableFrom || "").trim();
        const availableUntil = String(option?.availableUntil || "").trim();
        const startsAt = new Date(`${date}T${availableFrom}`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
            || !/^\d{2}:\d{2}$/.test(availableFrom)
            || !/^\d{2}:\d{2}$/.test(availableUntil)
            || availableFrom >= availableUntil
            || Number.isNaN(startsAt.getTime())
            || startsAt.getTime() <= Date.now()) {
            throw workflowConflict("replacement-availability-invalid", "Each replacement option needs a future date and a valid time range.");
        }
        return { date, availableFrom, availableUntil };
    });
    const unique = new Set(normalized.map((option) => `${option.date}|${option.availableFrom}|${option.availableUntil}`));
    if (unique.size !== normalized.length) {
        throw workflowConflict("replacement-availability-duplicate", "Replacement availability options must be different.");
    }
    return normalized;
}

function validatedHandoverReplacementAvailabilityOptions(options) {
    if (!Array.isArray(options) || options.length < 1 || options.length > 2) {
        throw workflowConflict("replacement-availability-required", "Provide one or two preferred handover times.");
    }
    const normalized = options.map((option) => {
        const date = String(option?.date || "").trim();
        const preferredTime = String(option?.preferredTime || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(preferredTime)) {
            throw workflowConflict("replacement-availability-invalid", "Each option needs a valid preferred date and time.");
        }
        const preferredAt = new Date(`${date}T${preferredTime}`);
        if (Number.isNaN(preferredAt.getTime()) || preferredAt.getTime() <= Date.now()) {
            throw workflowConflict("replacement-availability-past", "Preferred handover times must be in the future.");
        }
        return { date, preferredTime, preferredAt };
    });
    const unique = new Set(normalized.map((option) => `${option.date}|${option.preferredTime}`));
    if (unique.size !== normalized.length) {
        throw workflowConflict("replacement-availability-duplicate", "Preferred handover times must be different.");
    }
    return normalized;
}

function scheduleFitsAvailability(scheduledAt, options) {
    const date = scheduledAt instanceof Date ? scheduledAt : scheduledAt?.toDate?.();
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
    const dateKey = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
    const timeKey = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    return Array.isArray(options) && options.some((option) =>
        option?.date === dateKey
        && timeKey >= option.availableFrom
        && timeKey < option.availableUntil
    );
}

export async function requestHomeVisitAvailabilityAtomically(db, applicationId, adminId) {
    const applicationRef = doc(db, "applications", applicationId);
    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(applicationRef);
        const application = requireDocument(snapshot, "application-missing", "This application no longer exists.");
        if (canonicalApplicationStatus(application.status) !== "reviewing") {
            throw workflowConflict("application-stale", "Only an application under review can be asked for current Home Visit availability.");
        }
        transaction.update(applicationRef, {
            homeVisitAvailabilityStatus: "requested",
            homeVisitAvailabilityRequestedAt: serverTimestamp(),
            homeVisitAvailabilityRequestedBy: adminId,
            updatedAt: serverTimestamp()
        });
        return application;
    });
}

export async function submitHomeVisitAvailabilityAtomically(db, applicationId, userId, availabilityData) {
    const applicationRef = doc(db, "applications", applicationId);
    const options = validatedAvailabilityOptions(availabilityData.options);
    const address = String(availabilityData.address || "").trim();
    const contactNumber = String(availabilityData.contactNumber || "").trim();
    const notes = String(availabilityData.notes || "").trim();
    if (!address || !contactNumber) {
        throw workflowConflict("home-visit-contact-missing", "Confirm your current residential address and contact number before submitting availability.");
    }
    if (address.length > 500 || contactNumber.length > 50 || notes.length > 1000) {
        throw workflowConflict("home-visit-details-too-long", "Shorten the address, contact number, or scheduling notes before continuing.");
    }

    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(applicationRef);
        const application = requireDocument(snapshot, "application-missing", "This application no longer exists.");
        const appointmentId = application.activeAppointmentId || null;
        const appointmentSnapshot = appointmentId
            ? await transaction.get(doc(db, "appointments", appointmentId))
            : null;
        const activeAppointmentStatus = canonicalAppointmentStatus(appointmentSnapshot?.exists() ? appointmentSnapshot.data().status : "");
        if ((application.userId || application.applicantId) !== userId) {
            throw workflowConflict("application-forbidden", "You can only update your own application.");
        }
        if (canonicalApplicationStatus(application.status) !== "reviewing"
            || !["requested", "submitted"].includes(application.homeVisitAvailabilityStatus)) {
            throw workflowConflict("availability-not-requested", "HALAS has not requested current Home Visit availability for this application.");
        }
        if (["proposed", "scheduled", "reschedule_requested", "cancel_requested"].includes(activeAppointmentStatus)) {
            throw workflowConflict("availability-locked", "A Home Visit is already being arranged. Use Request Another Schedule if the proposed time no longer works.");
        }
        transaction.update(applicationRef, {
            homeVisitAvailabilityStatus: "submitted",
            homeVisitAvailabilityOptions: options,
            homeVisitSchedulingNotes: notes,
            homeVisitAddressConfirmed: true,
            confirmedHomeVisitAddress: address,
            confirmedContactNumber: contactNumber,
            homeVisitAddressConfirmedAt: serverTimestamp(),
            homeVisitAvailabilitySubmittedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        return { ...application, homeVisitAvailabilityOptions: options };
    });
}

export async function proposeHomeVisitAtomically(db, applicationId, appointmentData) {
    const scheduledMillis = appointmentData.scheduledAt instanceof Date
        ? appointmentData.scheduledAt.getTime()
        : appointmentData.scheduledAt?.toMillis?.();
    if (!Number.isFinite(scheduledMillis) || scheduledMillis <= Date.now()) {
        throw workflowConflict("invalid-visit-time", "Choose a future Home Visit date and time.");
    }
    const applicationRef = doc(db, "applications", applicationId);
    const appointmentId = `${applicationId}_visit`;
    const appointmentRef = doc(db, "appointments", appointmentId);
    const slotKey = visitSlotKey(appointmentData.scheduledAt);
    const slotId = visitSlotId(appointmentData.scheduledAt);
    const slotRef = doc(db, "visitSlots", slotId);

    return runTransaction(db, async (transaction) => {
        const [applicationSnapshot, appointmentSnapshot] = await Promise.all([
            transaction.get(applicationRef),
            transaction.get(appointmentRef)
        ]);
        const application = requireDocument(applicationSnapshot, "application-missing", "This application no longer exists.");
        const status = canonicalApplicationStatus(application.status);
        const existingAppointment = appointmentSnapshot.exists() ? appointmentSnapshot.data() : null;
        if (existingAppointment && existingAppointment.applicationId !== applicationId) {
            throw workflowConflict("appointment-stale", "The Home Visit link changed. Refresh before scheduling it.");
        }
        const oldSlotId = appointmentSlotId(existingAppointment);
        const oldSlotRef = oldSlotId ? doc(db, "visitSlots", oldSlotId) : null;
        const slotRefs = [slotRef];
        if (oldSlotRef && oldSlotRef.path !== slotRef.path) slotRefs.push(oldSlotRef);
        const slotSnapshots = await Promise.all(slotRefs.map((reference) => transaction.get(reference)));
        const slotSnapshot = slotSnapshots[0];
        const oldSlotSnapshot = oldSlotRef
            ? slotSnapshots.find((snapshot) => snapshot.ref.path === oldSlotRef.path)
            : null;

        if (status === "reviewing"
            && existingAppointment
            && canonicalAppointmentStatus(existingAppointment.status) === "proposed"
            && sameInstant(appointmentSnapshot.data().scheduledAt, appointmentData.scheduledAt)
            && appointmentSnapshot.data().slotId === slotId
            && appointmentSnapshot.data().slotKey === slotKey
            && slotSnapshot.exists()
            && slotSnapshot.data().appointmentId === appointmentId
            && slotSnapshot.data().slotKey === slotKey) {
            return { created: false, updated: false, appointmentId, appointment: appointmentSnapshot.data() };
        }
        if (status !== "reviewing") {
            throw workflowConflict("application-stale", "This application is no longer eligible for a Home Visit proposal.");
        }
        if (application.homeVisitAvailabilityStatus !== "submitted"
            || application.homeVisitAddressConfirmed !== true
            || !application.confirmedHomeVisitAddress
            || !application.confirmedContactNumber) {
            throw workflowConflict("availability-missing", "The adopter must confirm their Home Visit address and submit current availability before a schedule can be proposed.");
        }
        const existingStatus = canonicalAppointmentStatus(existingAppointment?.status);
        const proposalAvailabilityOptions = existingStatus === "reschedule_requested"
            ? existingAppointment.replacementAvailabilityOptions
            : application.homeVisitAvailabilityOptions;
        if (!Array.isArray(proposalAvailabilityOptions)
            || !scheduleFitsAvailability(appointmentData.scheduledAt, proposalAvailabilityOptions)) {
            throw workflowConflict("outside-adopter-availability", "Choose a Home Visit time inside one of the adopter's current availability options.");
        }
        if (existingAppointment
            && !["reschedule_requested", "cancel_requested", "cancelled", "completed", "unable_to_complete"].includes(existingStatus)) {
            throw workflowConflict("appointment-exists", "This Home Visit changed after the page loaded. Refresh before scheduling another time.");
        }
        if (existingAppointment) {
            requireStatusTransition("appointment", existingAppointment.status, "proposed", canTransitionAppointmentStatus);
        }
        requireStatusTransition("application", application.status, "reviewing", canTransitionApplicationStatus);
        if (slotSnapshot.exists() && slotSnapshot.data().appointmentId !== appointmentId) {
            throw workflowConflict("slot-taken", "Another admin booked this time slot. Choose another time.");
        }
        if (oldSlotRef && oldSlotSnapshot?.exists() && oldSlotSnapshot.data().appointmentId !== appointmentId) {
            throw workflowConflict("slot-inconsistent", "The existing Home Visit no longer owns its expected schedule slot.");
        }

        transaction.set(appointmentRef, {
            ...appointmentData,
            applicationId,
            type: "home_visit",
            homeVisitAddressSnapshot: application.confirmedHomeVisitAddress,
            contactNumberSnapshot: application.confirmedContactNumber,
            availabilityOptions: proposalAvailabilityOptions,
            schedulingNotes: application.homeVisitSchedulingNotes || "",
            slotId,
            slotKey,
            status: "proposed",
            proposedAt: serverTimestamp(),
            proposedBy: appointmentData.proposedBy || appointmentData.createdBy,
            confirmedAt: null,
            completedAt: null,
            evaluationMessage: null,
            unableToCompleteReason: null,
            unableToCompleteAt: null,
            unableToCompleteBy: null,
            requestType: null,
            requestStatus: null,
            requestNote: null,
            requestedAt: null,
            requestResolvedAt: null,
            cancelledAt: null,
            cancelledBy: null,
            cancellationReason: null,
            createdAt: existingAppointment?.createdAt || serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        if (slotSnapshot.exists()) {
            transaction.update(slotRef, { updatedAt: serverTimestamp() });
        } else {
            transaction.set(slotRef, slotPayload(appointmentId, applicationId, appointmentData.scheduledAt, slotKey));
        }
        if (oldSlotRef && oldSlotRef.path !== slotRef.path && oldSlotSnapshot?.exists()) transaction.delete(oldSlotRef);
        transaction.update(applicationRef, {
            status: "reviewing",
            visitScheduledAt: null,
            activeAppointmentId: appointmentId,
            updatedAt: serverTimestamp()
        });

        return { created: !existingAppointment, updated: Boolean(existingAppointment), appointmentId, appointment: { ...appointmentData, applicationId, slotId, slotKey, status: "proposed" } };
    });
}

// Kept as a compatibility export for older imports. New callers should use the
// proposal name because an admin-selected time still needs adopter confirmation.
// Compatibility alias for older callers. The behavior is intentionally the
// proposal workflow; an adopter confirmation is still required before the
// application or appointment becomes scheduled.
export async function scheduleVisitAtomically(db, applicationId, appointmentData) {
    return proposeHomeVisitAtomically(db, applicationId, appointmentData);
}

export async function confirmHomeVisitScheduleAtomically(db, appointmentId, userId) {
    const appointmentRef = doc(db, "appointments", appointmentId);
    return runTransaction(db, async (transaction) => {
        const appointmentSnapshot = await transaction.get(appointmentRef);
        const appointment = requireDocument(appointmentSnapshot, "appointment-missing", "This Home Visit no longer exists.");
        const applicationRef = doc(db, "applications", appointment.applicationId);
        const applicationSnapshot = await transaction.get(applicationRef);
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");

        if ((appointment.userId || appointment.applicantId) !== userId
            || (application.userId || application.applicantId) !== userId) {
            throw workflowConflict("appointment-forbidden", "You can only confirm your own Home Visit proposal.");
        }
        if (canonicalAppointmentStatus(appointment.status) !== "proposed"
            || canonicalApplicationStatus(application.status) !== "reviewing") {
            throw workflowConflict("appointment-stale", "This Home Visit proposal is no longer awaiting confirmation.");
        }
        const scheduledMillis = appointment.scheduledAt?.toMillis?.() ?? new Date(appointment.scheduledAt).getTime();
        if (!Number.isFinite(scheduledMillis) || scheduledMillis <= Date.now()) {
            throw workflowConflict("appointment-time-passed", "This proposed Home Visit time has passed. Request another schedule.");
        }
        requireStatusTransition("appointment", appointment.status, "scheduled", canTransitionAppointmentStatus);
        requireStatusTransition("application", application.status, "home_visit_scheduled", canTransitionApplicationStatus);
        transaction.update(appointmentRef, {
            status: "scheduled",
            confirmedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        transaction.update(applicationRef, {
            status: "home_visit_scheduled",
            visitScheduledAt: appointment.scheduledAt,
            activeAppointmentId: appointmentId,
            updatedAt: serverTimestamp()
        });
        return appointment;
    });
}

export async function requestHomeVisitChangeAtomically(db, appointmentId, userId, requestType, requestNote, replacementAvailabilityOptions = []) {
    const type = requestType === "cancel" ? "cancel" : "reschedule";
    const note = type === "cancel"
        ? normalizedDecisionReason(requestNote, `${type}-request-reason`)
        : String(requestNote || "").trim();
    const replacementOptions = type === "reschedule"
        ? validatedReplacementAvailabilityOptions(replacementAvailabilityOptions)
        : [];
    if (note.length > 500) {
        throw workflowConflict("reschedule-request-notes-too-long", "Keep the reschedule notes under 500 characters.");
    }
    const appointmentRef = doc(db, "appointments", appointmentId);
    return runTransaction(db, async (transaction) => {
        const appointmentSnapshot = await transaction.get(appointmentRef);
        const appointment = requireDocument(appointmentSnapshot, "appointment-missing", "This Home Visit no longer exists.");
        const applicationRef = doc(db, "applications", appointment.applicationId);
        const slotId = appointmentSlotId(appointment);
        const slotRef = slotId ? doc(db, "visitSlots", slotId) : null;
        const applicationSnapshot = await transaction.get(applicationRef);
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");
        if ((appointment.userId || appointment.applicantId) !== userId
            || (application.userId || application.applicantId) !== userId) {
            throw workflowConflict("appointment-forbidden", "You can only change your own Home Visit.");
        }
        if (!["proposed", "scheduled"].includes(canonicalAppointmentStatus(appointment.status))) {
            throw workflowConflict("appointment-stale", "This Home Visit can no longer be changed.");
        }
        requireStatusTransition("appointment", appointment.status, `${type}_requested`, canTransitionAppointmentStatus);
        requireStatusTransition("application", application.status, "reviewing", canTransitionApplicationStatus);
        transaction.update(appointmentRef, {
            status: `${type}_requested`,
            requestType: type,
            requestStatus: "pending",
            requestNote: note,
            ...(type === "reschedule" ? { replacementAvailabilityOptions: replacementOptions } : {}),
            requestedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        transaction.update(applicationRef, {
            status: "reviewing",
            visitScheduledAt: null,
            activeAppointmentId: appointmentId,
            updatedAt: serverTimestamp()
        });
        if (slotRef) transaction.delete(slotRef);
        return appointment;
    });
}

export async function completeHomeEvaluationAtomically(db, appointmentId, adminId, evaluation) {
    const result = normalizedStatus(evaluation?.evaluationResult);
    if (!["suitable", "follow_up", "unsuitable"].includes(result)) {
        throw workflowConflict("evaluation-result-invalid", "Choose Suitable, Needs Follow-up, or Unsuitable.");
    }
    const requiredFields = [
        "addressVerified", "residenceTypeConfirmed", "householdAgreement", "petAllowed",
        "environmentSafe", "spaceAppropriate", "existingPetsConsidered",
        "potentialSafetyHazards", "staffObservations", "evaluationNotes", "adopterMessage"
    ];
    if (requiredFields.some((field) => evaluation?.[field] === undefined || evaluation?.[field] === null)) {
        throw workflowConflict("evaluation-incomplete", "Complete every Home Evaluation field before saving the result.");
    }
    const adopterMessage = String(evaluation.adopterMessage || "").trim();
    if (!adopterMessage || adopterMessage.length > 500) {
        throw workflowConflict("evaluation-message-invalid", "Enter an adopter-visible message of 500 characters or fewer.");
    }
    const appointmentRef = doc(db, "appointments", appointmentId);
    const evaluationRef = doc(db, "homeEvaluations", appointmentId);
    return runTransaction(db, async (transaction) => {
        const appointmentSnapshot = await transaction.get(appointmentRef);
        const appointment = requireDocument(appointmentSnapshot, "appointment-missing", "This Home Visit no longer exists.");
        const applicationRef = doc(db, "applications", appointment.applicationId);
        const slotId = appointmentSlotId(appointment);
        const slotRef = slotId ? doc(db, "visitSlots", slotId) : null;
        const [applicationSnapshot, slotSnapshot, existingEvaluationSnapshot] = await Promise.all([
            transaction.get(applicationRef),
            slotRef ? transaction.get(slotRef) : Promise.resolve(null),
            transaction.get(evaluationRef)
        ]);
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");
        const scheduledMillis = appointment.scheduledAt?.toMillis?.() ?? new Date(appointment.scheduledAt).getTime();
        if (canonicalAppointmentStatus(appointment.status) !== "scheduled"
            || canonicalApplicationStatus(application.status) !== "home_visit_scheduled"
            || application.activeAppointmentId !== appointmentId) {
            throw workflowConflict("appointment-stale", "Only a confirmed, scheduled Home Visit can be evaluated.");
        }
        if (!Number.isFinite(scheduledMillis) || Date.now() < scheduledMillis) {
            throw workflowConflict("home-visit-not-started", "The Home Visit cannot be completed before its scheduled time.");
        }
        if (!slotSnapshot?.exists() || slotSnapshot.data().appointmentId !== appointmentId) {
            throw workflowConflict("slot-missing", "The Home Visit schedule lock is missing.");
        }
        const nextApplicationStatus = result === "suitable" ? "home_visit_completed" : "reviewing";
        requireStatusTransition("appointment", appointment.status, "completed", canTransitionAppointmentStatus);
        requireStatusTransition("application", application.status, nextApplicationStatus, canTransitionApplicationStatus);
        const existingEvaluation = existingEvaluationSnapshot.exists() ? existingEvaluationSnapshot.data() : null;
        const priorEvaluation = existingEvaluation?.evaluatedAt ? [{
            evaluatedAt: existingEvaluation.evaluatedAt,
            evaluatedBy: existingEvaluation.evaluatedBy || "",
            evaluationResult: existingEvaluation.evaluationResult || "",
            evaluationNotes: existingEvaluation.evaluationNotes || ""
        }] : [];
        const evaluationHistory = [
            ...(Array.isArray(existingEvaluation?.evaluationHistory) ? existingEvaluation.evaluationHistory : []),
            ...priorEvaluation
        ].slice(-10);
        transaction.update(appointmentRef, {
            status: "completed",
            evaluationMessage: adopterMessage,
            completedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        transaction.set(evaluationRef, {
            applicationId: appointment.applicationId,
            appointmentId,
            addressVerified: evaluation.addressVerified,
            residenceTypeConfirmed: evaluation.residenceTypeConfirmed,
            householdAgreement: evaluation.householdAgreement,
            petAllowed: evaluation.petAllowed,
            environmentSafe: evaluation.environmentSafe,
            spaceAppropriate: evaluation.spaceAppropriate,
            existingPetsConsidered: evaluation.existingPetsConsidered,
            potentialSafetyHazards: String(evaluation.potentialSafetyHazards).trim(),
            staffObservations: String(evaluation.staffObservations).trim(),
            evaluationNotes: String(evaluation.evaluationNotes).trim(),
            evaluationResult: result,
            evaluatedBy: adminId,
            evaluatedAt: serverTimestamp(),
            evaluationHistory
        });
        transaction.update(applicationRef, {
            status: nextApplicationStatus,
            visitCompletedAt: result === "suitable" ? serverTimestamp() : null,
            activeAppointmentId: appointmentId,
            updatedAt: serverTimestamp()
        });
        transaction.delete(slotRef);
        return { ...appointment, evaluationResult: result, evaluationMessage: adopterMessage };
    });
}

export async function closeHomeVisitAtomically(db, appointmentId, adminId, outcome, reason) {
    const normalizedOutcome = outcome === "unable_to_complete" ? "unable_to_complete" : "cancelled";
    const normalizedReason = normalizedDecisionReason(reason, normalizedOutcome === "cancelled" ? "cancellation-reason" : "outcome-reason");
    const appointmentRef = doc(db, "appointments", appointmentId);
    return runTransaction(db, async (transaction) => {
        const appointmentSnapshot = await transaction.get(appointmentRef);
        const appointment = requireDocument(appointmentSnapshot, "appointment-missing", "This Home Visit no longer exists.");
        const appointmentStatus = canonicalAppointmentStatus(appointment.status);
        if (!["proposed", "scheduled", "reschedule_requested", "cancel_requested"].includes(appointmentStatus)) {
            throw workflowConflict("appointment-stale", "This Home Visit is no longer active.");
        }
        if (normalizedOutcome === "unable_to_complete") {
            const scheduledMillis = appointment.scheduledAt?.toMillis?.() ?? new Date(appointment.scheduledAt).getTime();
            if (appointmentStatus !== "scheduled" || !Number.isFinite(scheduledMillis) || Date.now() < scheduledMillis) {
                throw workflowConflict("home-visit-not-started", "Unable to Complete is available only after a confirmed Home Visit reaches its scheduled time.");
            }
        }
        const applicationRef = doc(db, "applications", appointment.applicationId);
        const slotId = appointmentSlotId(appointment);
        const slotRef = slotId ? doc(db, "visitSlots", slotId) : null;
        const [applicationSnapshot, slotSnapshot] = await Promise.all([
            transaction.get(applicationRef),
            slotRef ? transaction.get(slotRef) : Promise.resolve(null)
        ]);
        const application = requireDocument(applicationSnapshot, "application-missing", "The linked application no longer exists.");
        const applicationStatus = canonicalApplicationStatus(application.status);
        const expectedApplicationState = appointmentStatus === "scheduled"
            ? applicationStatus === "home_visit_scheduled"
            : ["reviewing", "home_visit_scheduled"].includes(applicationStatus);
        if (application.activeAppointmentId !== appointmentId || !expectedApplicationState) {
            throw workflowConflict("application-stale", "The linked application changed after the page loaded. Refresh before closing this Home Visit.");
        }
        requireStatusTransition("appointment", appointment.status, normalizedOutcome, canTransitionAppointmentStatus);
        requireStatusTransition("application", application.status, "reviewing", canTransitionApplicationStatus);
        const ownsSlot = Boolean(slotSnapshot?.exists() && slotSnapshot.data().appointmentId === appointmentId);
        const updates = {
            status: normalizedOutcome,
            updatedAt: serverTimestamp()
        };
        if (normalizedOutcome === "cancelled") {
            updates.cancelledAt = serverTimestamp();
            updates.cancelledBy = adminId;
            updates.cancellationReason = normalizedReason;
        } else {
            updates.unableToCompleteAt = serverTimestamp();
            updates.unableToCompleteBy = adminId;
            updates.unableToCompleteReason = normalizedReason;
        }
        if (appointment.requestStatus === "pending") {
            updates.requestStatus = "closed";
            updates.requestResolvedAt = serverTimestamp();
        }
        transaction.update(appointmentRef, updates);
        transaction.update(applicationRef, {
            status: "reviewing",
            visitScheduledAt: null,
            visitCompletedAt: null,
            activeAppointmentId: appointmentId,
            updatedAt: serverTimestamp()
        });
        if (ownsSlot) transaction.delete(slotRef);
        return appointment;
    });
}

export async function transitionVisitAtomically(db, appointmentId, nextStatus, options = {}) {
    if (nextStatus === "cancelled") {
        return closeHomeVisitAtomically(db, appointmentId, options.adminId || options.cancelledBy, "cancelled", options.reason || "Cancelled by shelter staff.");
    }
    throw workflowConflict("evaluation-required", "Complete the structured Home Evaluation instead of marking the Home Visit completed directly.");
}

export async function resolveVisitRequestAtomically(db, appointmentId, resolution) {
    const requestType = resolution?.requestType;
    const decision = resolution?.decision;
    if (!["cancel", "reschedule"].includes(requestType) || !["approved", "rejected"].includes(decision)) {
        throw workflowConflict("request-invalid", "Choose a valid response to the current visit request.");
    }
    if (decision === "approved" && requestType === "reschedule") {
        const scheduledMillis = resolution.scheduledAt instanceof Date
            ? resolution.scheduledAt.getTime()
            : resolution.scheduledAt?.toMillis?.();
        if (!Number.isFinite(scheduledMillis) || scheduledMillis <= Date.now()) {
            throw workflowConflict("invalid-visit-time", "Choose a future date and time before approving the reschedule.");
        }
    }
    const appointmentRef = doc(db, "appointments", appointmentId);
    return runTransaction(db, async (transaction) => {
        const appointmentSnapshot = await transaction.get(appointmentRef);
        const appointment = requireDocument(appointmentSnapshot, "appointment-missing", "This visit no longer exists.");
        const expectedStatus = `${requestType}_requested`;
        if (canonicalAppointmentStatus(appointment.status) !== expectedStatus
            || appointment.requestType !== requestType
            || appointment.requestStatus !== "pending") {
            throw workflowConflict("request-stale", "This visit request has already been resolved or changed.");
        }
        if (!appointment.applicationId) {
            throw workflowConflict("visit-inconsistent", "This visit is no longer linked to an application.");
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

        const applicationAdopterId = application.userId || application.applicantId;
        if (canonicalApplicationStatus(application.status) !== "home_visit_scheduled"
            || application.activeAppointmentId !== appointmentId
            || application.petId !== appointment.petId
            || applicationAdopterId !== (appointment.userId || appointment.applicantId)) {
            throw workflowConflict("application-stale", "The linked application or active visit changed. Refresh before resolving this request.");
        }
        if (oldSlotRef && (!oldSlotSnapshot?.exists()
            || oldSlotSnapshot.data().appointmentId !== appointmentId
            || oldSlotSnapshot.data().applicationId !== appointment.applicationId)) {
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
        if (decision === "approved" && requestType === "cancel") {
            requireStatusTransition("appointment", appointment.status, "cancelled", canTransitionAppointmentStatus);
            requireStatusTransition("application", application.status, "reviewing", canTransitionApplicationStatus);
            updates.status = "cancelled";
            transaction.update(applicationRef, {
                status: "reviewing",
                visitCompletedAt: null,
                activeAppointmentId: appointmentId,
                updatedAt: serverTimestamp()
            });
            if (oldSlotRef) transaction.delete(oldSlotRef);
        } else if (decision === "approved" && requestType === "reschedule") {
            requireStatusTransition("appointment", appointment.status, "scheduled", canTransitionAppointmentStatus);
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
            const scheduledMillis = appointment.scheduledAt?.toMillis?.() ?? new Date(appointment.scheduledAt).getTime();
            if (!oldSlotRef || !oldSlotSnapshot?.exists()
                || !Number.isFinite(scheduledMillis) || scheduledMillis <= Date.now()) {
                throw workflowConflict("visit-time-stale", "The original visit time has passed. Refresh and choose a new schedule instead.");
            }
            requireStatusTransition("appointment", appointment.status, "scheduled", canTransitionAppointmentStatus);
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
