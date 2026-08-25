const { after, before, beforeEach, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} = require("@firebase/rules-unit-testing");
const {
  doc,
  getDoc,
  getDocs,
  collection,
  deleteField,
  deleteDoc,
  limit,
  query,
  runTransaction,
  where,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
  updateDoc
} = require("firebase/firestore");

const PROJECT_ID = "feedsight-production";
const USER_ID = "adopter-user";
const OTHER_USER_ID = "other-adopter";
const THIRD_USER_ID = "third-adopter";
const ADMIN_ID = "shelter-admin";
const PET_ID = "available-pet";
const BASE_SLOT_MILLIS = Math.floor(Date.now() / 60_000) * 60_000 + 86_400_000;

let testEnv;

function applicationId(userId = USER_ID, petId = PET_ID) {
  return `${userId}_${petId}`;
}

function appointmentId(userId = USER_ID, petId = PET_ID) {
  return `${applicationId(userId, petId)}_visit`;
}

function visitSlotKey(suffix = "primary") {
  const offsets = { primary: 0, first: 60_000, second: 120_000, rescheduled: 180_000, later: 240_000 };
  return BASE_SLOT_MILLIS + (offsets[suffix] ?? 300_000);
}

function visitSlotId(suffix = "primary") {
  return String(visitSlotKey(suffix));
}

function visitSlotTimestamp(suffix = "primary") {
  return Timestamp.fromMillis(visitSlotKey(suffix));
}

function validApplication(overrides = {}) {
  return {
    userId: USER_ID,
    applicantId: USER_ID,
    applicantName: "Alex Adopter",
    adopterName: "Alex Adopter",
    applicantEmail: "alex@example.test",
    email: "alex@example.test",
    contactNumber: "+976 9911 2233",
    address: "123 Sanctuary Road",
    petId: PET_ID,
    petName: "Milo",
    petType: "Dog",
    petBreed: "Mixed Breed",
    homeType: "House",
    ownership: "Own",
    currentPets: "None",
    children: "None",
    householdNotes: "Quiet household",
    petExperience: "Some experience",
    dailySchedule: "Flexible schedule",
    adoptionReason: "Ready to provide a permanent home.",
    carePlan: "Daily exercise, vet care, training, and safe housing.",
    status: "pending",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

function validMessage(overrides = {}) {
  return {
    userId: USER_ID,
    senderId: USER_ID,
    senderRole: "user",
    senderName: "Alex Adopter",
    email: "alex@example.test",
    subject: "Adoption question",
    message: "Could you tell me more about Milo?",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

function validNotification(overrides = {}) {
  return {
    userId: USER_ID,
    audience: "adopter",
    title: "Application Updated",
    message: "Your application has a new update.",
    type: "application",
    status: "unread",
    applicationId: applicationId(),
    petId: PET_ID,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

function withdrawalFields(reason = "Personal circumstances") {
  return {
    status: "withdrawn",
    withdrawnAt: serverTimestamp(),
    withdrawalReason: reason,
    updatedAt: serverTimestamp()
  };
}

function rejectionFields(reason = "Current housing setup is not suitable for this pet.", rejectedBy = ADMIN_ID) {
  return {
    status: "rejected",
    rejectionReason: reason,
    rejectedAt: serverTimestamp(),
    rejectedBy,
    updatedAt: serverTimestamp()
  };
}

async function submitApplicationTransaction(db, {
  userId = USER_ID,
  petId = PET_ID,
  onFirstRead = null
} = {}) {
  const petRef = doc(db, "pets", petId);
  const applicationRef = doc(db, "applications", applicationId(userId, petId));
  let attempt = 0;

  return runTransaction(db, async (transaction) => {
    const pet = await transaction.get(petRef);
    attempt += 1;
    if (attempt === 1 && onFirstRead) await onFirstRead();
    if (!pet.exists()) throw new Error("Pet does not exist.");
    const petData = pet.data();
    if (petData.status !== "available"
        || ![undefined, "available"].includes(petData.adoptionStatus)
        || (petData.activeAdoptionId ?? null) !== null) {
      throw new Error("Pet is unavailable.");
    }
    if (petData.lifecycleLocked === false) {
      transaction.update(petRef, {
        lifecycleLocked: true,
        updatedAt: serverTimestamp()
      });
    }
    transaction.set(applicationRef, validApplication({
      userId,
      applicantId: userId,
      petId,
      petName: petData.name,
      petType: petData.type,
      petBreed: petData.breed,
      status: "pending",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
  });
}

function userDb(userId = USER_ID) {
  return testEnv.authenticatedContext(userId, {
    email: `${userId}@example.test`,
    email_verified: true
  }).firestore();
}

function unverifiedUserDb(userId = USER_ID) {
  return testEnv.authenticatedContext(userId, {
    email: `${userId}@example.test`,
    email_verified: false
  }).firestore();
}

function adminDb() {
  return testEnv.authenticatedContext(ADMIN_ID, {
    email: "admin@example.test"
  }).firestore();
}

async function seedPet({ id = PET_ID, status = "available", lifecycleLocked = true } = {}) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "pets", id), {
      name: "Milo",
      type: "Dog",
      breed: "Mixed Breed",
      status,
      adoptionStatus: status,
      activeAdoptionId: null,
      lifecycleLocked
    });
  });
}

async function seedAdmin() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", ADMIN_ID), {
      uid: ADMIN_ID,
      role: "admin"
    });
    await Promise.all([USER_ID, OTHER_USER_ID, THIRD_USER_ID].map((userId) => setDoc(doc(db, "users", userId), {
      uid: userId,
      role: "user"
    })));
  });
}

async function createValidApplication() {
  await setDoc(
    doc(userDb(), "applications", applicationId()),
    validApplication()
  );
}

async function createApplicationFor(userId) {
  await setDoc(
    doc(userDb(userId), "applications", applicationId(userId)),
    validApplication({ userId, applicantId: userId })
  );
}

function scheduledVisitData({
  userId = USER_ID,
  petId = PET_ID,
  slotId = visitSlotId(),
  scheduledAt = Timestamp.fromMillis(Number(slotId))
} = {}) {
  const appId = applicationId(userId, petId);
  return {
    applicationId: appId,
    userId,
    applicantId: userId,
    applicantName: "Alex Adopter",
    adopterName: "Alex Adopter",
    email: "alex@example.test",
    contactNumber: "+976 9911 2233",
    petId,
    petName: "Milo",
    scheduledAt,
    scheduleText: "Future visit",
    location: "HALAS Shelter Office",
    note: "Bring identification.",
    status: "scheduled",
    createdBy: ADMIN_ID,
    slotId,
    slotKey: Number(slotId),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

async function markApplicationReviewing(db, appId = applicationId()) {
  await updateDoc(doc(db, "applications", appId), {
    status: "reviewing",
    updatedAt: serverTimestamp()
  });
}

async function scheduleVisitBatch(db, options = {}) {
  const userId = options.userId || USER_ID;
  const petId = options.petId || PET_ID;
  const appId = applicationId(userId, petId);
  const apptId = appointmentId(userId, petId);
  const data = scheduledVisitData({ ...options, userId, petId });
  const batch = writeBatch(db);
  batch.set(doc(db, "appointments", apptId), data);
  batch.set(doc(db, "visitSlots", data.slotId), {
    appointmentId: apptId,
    applicationId: appId,
    slotKey: data.slotKey,
    scheduledAt: data.scheduledAt,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  batch.update(doc(db, "applications", appId), {
    status: "visit scheduled",
    visitScheduledAt: data.scheduledAt,
    activeAppointmentId: apptId,
    updatedAt: serverTimestamp()
  });
  await batch.commit();
  return data;
}

async function scheduleVisitTransaction(db, options = {}) {
  const userId = options.userId || USER_ID;
  const petId = options.petId || PET_ID;
  const appId = applicationId(userId, petId);
  const apptId = appointmentId(userId, petId);
  const data = scheduledVisitData({ ...options, userId, petId });
  const applicationRef = doc(db, "applications", appId);
  const appointmentRef = doc(db, "appointments", apptId);
  const slotRef = doc(db, "visitSlots", data.slotId);

  return runTransaction(db, async (transaction) => {
    const [application, appointment, slot] = await Promise.all([
      transaction.get(applicationRef),
      transaction.get(appointmentRef),
      transaction.get(slotRef)
    ]);
    if (!application.exists() || !["reviewing", "under review"].includes(application.data().status)) {
      throw new Error("Application is not schedulable.");
    }
    if (appointment.exists()) throw new Error("Application already has an appointment.");
    if (slot.exists()) throw new Error("Visit slot is already booked.");

    transaction.set(appointmentRef, data);
    transaction.set(slotRef, {
      appointmentId: apptId,
      applicationId: appId,
      slotKey: data.slotKey,
      scheduledAt: data.scheduledAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    transaction.update(applicationRef, {
      status: "visit scheduled",
      visitScheduledAt: data.scheduledAt,
      activeAppointmentId: apptId,
      updatedAt: serverTimestamp()
    });
    return { appointmentId: apptId, slotId: data.slotId };
  });
}

async function rescheduleVisitTransaction(db, {
  userId = USER_ID,
  petId = PET_ID,
  newSlotId
}) {
  const appId = applicationId(userId, petId);
  const apptId = appointmentId(userId, petId);
  const appointmentRef = doc(db, "appointments", apptId);
  const applicationRef = doc(db, "applications", appId);

  return runTransaction(db, async (transaction) => {
    const appointment = await transaction.get(appointmentRef);
    if (!appointment.exists() || appointment.data().status !== "reschedule requested") {
      throw new Error("Appointment is not awaiting reschedule.");
    }
    const oldSlotRef = doc(db, "visitSlots", appointment.data().slotId);
    const newSlotRef = doc(db, "visitSlots", newSlotId);
    const [oldSlot, newSlot] = await Promise.all([
      transaction.get(oldSlotRef),
      transaction.get(newSlotRef)
    ]);
    if (!oldSlot.exists() || oldSlot.data().appointmentId !== apptId) throw new Error("Current slot is missing.");
    if (newSlot.exists()) throw new Error("Requested slot is already booked.");

    const newSlotKey = Number(newSlotId);
    const newScheduledAt = Timestamp.fromMillis(newSlotKey);
    transaction.update(appointmentRef, {
      status: "scheduled",
      requestStatus: "approved",
      requestResolvedAt: serverTimestamp(),
      scheduledAt: newScheduledAt,
      scheduleText: "Rescheduled future visit",
      slotId: newSlotId,
      slotKey: newSlotKey,
      updatedAt: serverTimestamp()
    });
    transaction.update(applicationRef, {
      visitScheduledAt: newScheduledAt,
      activeAppointmentId: apptId,
      updatedAt: serverTimestamp()
    });
    transaction.delete(oldSlotRef);
    transaction.set(newSlotRef, {
      appointmentId: apptId,
      applicationId: appId,
      slotKey: newSlotKey,
      scheduledAt: newScheduledAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });
}

async function withdrawApplicationTransaction(db, userId = USER_ID, reason = "Personal circumstances") {
  const appId = applicationId(userId);
  const apptId = appointmentId(userId);
  const applicationRef = doc(db, "applications", appId);
  const appointmentRef = doc(db, "appointments", apptId);

  return runTransaction(db, async (transaction) => {
    const application = await transaction.get(applicationRef);
    if (!application.exists()) throw new Error("Application is missing.");
    const status = application.data().status;
    const shouldReadAppointment = status !== "visit completed"
      && (Boolean(application.data().activeAppointmentId) || status === "visit scheduled");
    const appointment = shouldReadAppointment ? await transaction.get(appointmentRef) : null;

    transaction.update(applicationRef, withdrawalFields(reason));
    if (appointment?.exists()
        && ["scheduled", "reschedule requested", "cancel requested"].includes(appointment.data().status)) {
      const updates = { status: "cancelled", updatedAt: serverTimestamp() };
      if (["reschedule requested", "cancel requested"].includes(appointment.data().status)) {
        updates.requestStatus = "closed";
        updates.requestResolvedAt = serverTimestamp();
      }
      transaction.update(appointmentRef, updates);
      transaction.delete(doc(db, "visitSlots", appointment.data().slotId));
    }
  });
}

async function completeVisitBatch(db, {
  userId = USER_ID,
  petId = PET_ID,
  slotId = visitSlotId()
} = {}) {
  const appId = applicationId(userId, petId);
  const apptId = appointmentId(userId, petId);
  const pastTime = Timestamp.fromMillis(Math.floor((Date.now() - 60_000) / 60_000) * 60_000);
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const bypassDb = context.firestore();
    await updateDoc(doc(bypassDb, "appointments", apptId), { scheduledAt: pastTime });
    await updateDoc(doc(bypassDb, "visitSlots", slotId), { scheduledAt: pastTime });
  });
  const batch = writeBatch(db);
  batch.update(doc(db, "appointments", apptId), {
    status: "completed",
    addressVerified: true,
    residenceTypeConfirmed: "House",
    householdAgreement: "yes",
    petAllowed: "yes",
    environmentSafe: true,
    spaceAppropriate: "suitable",
    existingPetsConsidered: "no_issue",
    potentialSafetyHazards: "None",
    staffObservations: "Home environment observed by shelter staff.",
    evaluationNotes: "Suitable for the selected pet.",
    evaluationResult: "suitable",
    evaluatedBy: ADMIN_ID,
    evaluatedAt: serverTimestamp(),
    completedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  batch.update(doc(db, "applications", appId), {
    status: "visit completed",
    visitCompletedAt: serverTimestamp(),
    activeAppointmentId: apptId,
    updatedAt: serverTimestamp()
  });
  batch.delete(doc(db, "visitSlots", slotId));
  await batch.commit();
}

function automaticApprovalBatch(db, {
  selectedUserId = USER_ID,
  competitors = []
} = {}) {
  const selectedId = applicationId(selectedUserId);
  const batch = writeBatch(db);
  batch.update(doc(db, "applications", selectedId), {
    status: "approved",
    updatedAt: serverTimestamp()
  });
  batch.update(doc(db, "pets", PET_ID), {
    status: "reserved",
    adoptionStatus: "reserved",
    activeAdoptionId: selectedId,
    reservedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  batch.set(doc(db, "adoptions", selectedId), {
    applicationId: selectedId,
    petId: PET_ID,
    adopterId: selectedUserId,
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
  competitors.forEach(({ userId, appointmentStatus = null, slotId = null }) => {
    const competitorId = applicationId(userId);
    const competitorAppointmentId = appointmentId(userId);
    const applicationUpdates = {
      ...rejectionFields("Another applicant was selected for this pet."),
      closedReason: "Another application for this pet was approved."
    };
    if (appointmentStatus) applicationUpdates.activeAppointmentId = competitorAppointmentId;
    batch.update(doc(db, "applications", competitorId), applicationUpdates);

    if (["scheduled", "reschedule requested", "cancel requested"].includes(appointmentStatus)) {
      const appointmentUpdates = {
        status: "cancelled",
        cancelledAt: serverTimestamp(),
        cancelledBy: ADMIN_ID,
        cancellationReason: "Pet reserved for another applicant.",
        updatedAt: serverTimestamp()
      };
      if (appointmentStatus !== "scheduled") {
        appointmentUpdates.requestStatus = "closed";
        appointmentUpdates.requestResolvedAt = serverTimestamp();
      }
      batch.update(doc(db, "appointments", competitorAppointmentId), appointmentUpdates);
      batch.delete(doc(db, "visitSlots", slotId));
    }
  });
  return batch;
}

async function seedPendingHandover({ handoverDate = Timestamp.fromDate(new Date(Date.now() - 60_000)), handoverStatus } = {}) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const id = applicationId();
    const now = Timestamp.now();

    await setDoc(doc(db, "applications", id), {
      ...validApplication({
        status: "approved",
        createdAt: now,
        updatedAt: now
      })
    });
    await setDoc(doc(db, "pets", PET_ID), {
      name: "Milo",
      type: "Dog",
      breed: "Mixed Breed",
      status: "reserved",
      adoptionStatus: "reserved",
      activeAdoptionId: id,
      reservedAt: now
    });
    const effectiveHandoverStatus = handoverStatus || (handoverDate ? "scheduled" : "not_scheduled");
    await setDoc(doc(db, "adoptions", id), {
      applicationId: id,
      petId: PET_ID,
      adopterId: USER_ID,
      approvalDate: now,
      handoverDate,
      handoverStatus: effectiveHandoverStatus,
      handoverProposedAt: handoverDate ? now : null,
      handoverProposedBy: handoverDate ? ADMIN_ID : null,
      handoverScheduledAt: handoverDate,
      handoverConfirmedAt: effectiveHandoverStatus === "scheduled" ? now : null,
      handoverLocation: handoverDate ? "HALAS Shelter" : "",
      handoverInstructions: "Bring one valid ID.",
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
      updatedAt: now
    });
  });
}

function completeHandoverBatch(db, { updateAdoption = true, updatePet = true } = {}) {
  const batch = writeBatch(db);
  if (updateAdoption) {
    batch.update(doc(db, "adoptions", applicationId()), {
      status: "completed",
      handoverStatus: "completed",
      handoverCompletedAt: serverTimestamp(),
      completedAt: serverTimestamp(),
      completedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
  }
  if (updatePet) {
    batch.update(doc(db, "pets", PET_ID), {
      status: "adopted",
      adoptionStatus: "adopted",
      adoptedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }
  return batch;
}

function cancelPendingAdoptionBatch(db, {
  updateApplication = true,
  updateAdoption = true,
  updatePet = true,
  cancellationReason = "The adopter can no longer complete the handover."
} = {}) {
  const batch = writeBatch(db);
  if (updateAdoption) {
    batch.update(doc(db, "adoptions", applicationId()), {
      status: "cancelled",
      cancelledAt: serverTimestamp(),
      cancelledBy: ADMIN_ID,
      cancellationReason,
      updatedAt: serverTimestamp()
    });
  }
  if (updateApplication) {
    batch.update(doc(db, "applications", applicationId()), {
      status: "cancelled",
      closedReason: "Approved adoption cancelled before handover.",
      updatedAt: serverTimestamp()
    });
  }
  if (updatePet) {
    batch.update(doc(db, "pets", PET_ID), {
      status: "available",
      adoptionStatus: "available",
      activeAdoptionId: null,
      reservedAt: null,
      updatedAt: serverTimestamp()
    });
  }
  return batch;
}

function handoverReplacementOptions(offsetHours = 24) {
  const preferredAt = new Date(Date.now() + offsetHours * 3_600_000);
  const date = preferredAt.toISOString().slice(0, 10);
  return [{
    date,
    preferredTime: preferredAt.toISOString().slice(11, 16),
    preferredAt: Timestamp.fromDate(preferredAt)
  }];
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(path.join(__dirname, "..", "firestore.rules"), "utf8")
    }
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedPet();
  await seedAdmin();
});

after(async () => {
  await testEnv.cleanup();
});

describe("users-security profile writes", () => {
  async function seedCompleteUserProfile(userId = USER_ID, overrides = {}) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "users", userId), {
        uid: userId,
        email: `${userId}@example.test`,
        role: "user",
        emailVerified: true,
        accountStatus: "active",
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
        ...overrides
      });
    });
  }

  test("[users-security] verified adopter can update a legitimate profile field", async () => {
    await seedCompleteUserProfile();
    await assertSucceeds(updateDoc(doc(userDb(), "users", USER_ID), {
      contactNumber: "+976 9900 1122",
      updatedAt: serverTimestamp()
    }));
  });

  test("[users-security] adopter cannot update another user's profile", async () => {
    await seedCompleteUserProfile(OTHER_USER_ID);
    await assertFails(updateDoc(doc(userDb(), "users", OTHER_USER_ID), {
      firstName: "Changed",
      updatedAt: serverTimestamp()
    }));
  });

  test("[users-security] adopter cannot change role", async () => {
    await seedCompleteUserProfile();
    await assertFails(updateDoc(doc(userDb(), "users", USER_ID), {
      role: "admin",
      updatedAt: serverTimestamp()
    }));
  });

  test("[users-security] adopter cannot change uid", async () => {
    await seedCompleteUserProfile();
    await assertFails(updateDoc(doc(userDb(), "users", USER_ID), {
      uid: OTHER_USER_ID,
      updatedAt: serverTimestamp()
    }));
  });

  test("[users-security] adopter cannot forge emailVerified", async () => {
    await seedCompleteUserProfile();
    await assertFails(updateDoc(doc(userDb(), "users", USER_ID), {
      emailVerified: false,
      updatedAt: serverTimestamp()
    }));
  });

  test("[users-security] adopter cannot forge accountStatus", async () => {
    await seedCompleteUserProfile(USER_ID, { accountStatus: "suspended" });
    await assertFails(updateDoc(doc(userDb(), "users", USER_ID), {
      emailVerified: true,
      accountStatus: "active",
      lastLoginAt: serverTimestamp()
    }));
  });

  test("[users-security] adopter cannot modify identity or audit fields", async () => {
    await seedCompleteUserProfile();
    await assertFails(updateDoc(doc(userDb(), "users", USER_ID), {
      email: "forged@example.test",
      createdAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
  });

  test("[users-security] adopter can update every field written by the Profile page", async () => {
    await seedCompleteUserProfile();
    await assertSucceeds(updateDoc(doc(userDb(), "users", USER_ID), {
      lastName: "Adopter",
      firstName: "Alex",
      middleInitial: "Q",
      middleName: "Q",
      contactNumber: "+976 9911 2233",
      address: "123 Sanctuary Road",
      completeAddress: "123 Sanctuary Road",
      city: "Ulaanbaatar",
      province: "Ulaanbaatar",
      zipCode: "14200",
      homeType: "House",
      ownership: "Own",
      currentPets: "One dog",
      children: "None",
      householdNotes: "Quiet household",
      preferredPet: "Dog",
      preferredAge: "Adult",
      preferredSize: "Medium",
      adoptionReason: "Ready to adopt.",
      updatedAt: serverTimestamp()
    }));
  });

  test("[users-security] unverified signup can create the actual user profile", async () => {
    const signupId = "new-signup-user";
    const db = testEnv.authenticatedContext(signupId, {
      email: "new-signup-user@example.test",
      email_verified: false
    }).firestore();
    await assertSucceeds(setDoc(doc(db, "users", signupId), {
      uid: signupId,
      lastName: "Adopter",
      firstName: "New",
      middleName: "",
      email: "new-signup-user@example.test",
      contactNumber: "+976 9911 2233",
      address: "123 Sanctuary Road",
      city: "Ulaanbaatar",
      province: "Ulaanbaatar",
      role: "user",
      profileCompletion: 80,
      emailVerified: false,
      accountStatus: "pending_email_verification",
      createdAt: serverTimestamp()
    }));
  });

  test("[users-security] signup cannot create an admin profile", async () => {
    const signupId = "forged-admin-signup";
    const db = testEnv.authenticatedContext(signupId, {
      email: "forged-admin-signup@example.test",
      email_verified: false
    }).firestore();
    await assertFails(setDoc(doc(db, "users", signupId), {
      uid: signupId,
      email: "forged-admin-signup@example.test",
      role: "admin",
      emailVerified: false,
      accountStatus: "pending_email_verification",
      createdAt: serverTimestamp()
    }));
  });

  test("[users-security] admin can update protected user fields", async () => {
    await seedCompleteUserProfile();
    await assertSucceeds(updateDoc(doc(adminDb(), "users", USER_ID), {
      accountStatus: "suspended",
      lastLoginAt: serverTimestamp()
    }));
  });

  test("[users-security] verified login can sync only trusted activation fields", async () => {
    await seedCompleteUserProfile(USER_ID, {
      emailVerified: false,
      accountStatus: "pending_email_verification"
    });
    await assertSucceeds(updateDoc(doc(userDb(), "users", USER_ID), {
      emailVerified: true,
      accountStatus: "active",
      lastLoginAt: serverTimestamp()
    }));
  });

  test("[users-security] unverified adopter cannot update profile fields", async () => {
    await seedCompleteUserProfile(USER_ID, { emailVerified: false, accountStatus: "pending_email_verification" });
    await assertFails(updateDoc(doc(unverifiedUserDb(), "users", USER_ID), {
      contactNumber: "+976 9900 1122",
      updatedAt: serverTimestamp()
    }));
  });
});

describe("pass-2 private pet profile access", () => {
  test("[pass-2] normal adopter cannot read private petProfiles", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "petProfiles", PET_ID), {
        name: "Milo",
        previousOwnerInformation: "Private intake contact details"
      });
    });
    await assertFails(getDoc(doc(userDb(), "petProfiles", PET_ID)));
  });

  test("[pass-2] admin can retain and read previous-owner information in petProfiles", async () => {
    const db = adminDb();
    await assertSucceeds(setDoc(doc(db, "petProfiles", PET_ID), {
      name: "Milo",
      previousOwnerInformation: "Private intake contact details"
    }));
    const profile = await assertSucceeds(getDoc(doc(db, "petProfiles", PET_ID)));
    assert.equal(profile.data().previousOwnerInformation, "Private intake contact details");
  });
});

describe("pet publication lifecycle", () => {
  test("allows deleting only an explicitly unlocked pet with no lifecycle history", async () => {
    await seedPet({ id: "clean-pet", lifecycleLocked: false });
    await assertSucceeds(deleteDoc(doc(adminDb(), "pets", "clean-pet")));
  });

  test("protects legacy or history-locked pet listings from deletion", async () => {
    await assertFails(deleteDoc(doc(adminDb(), "pets", PET_ID)));

    await seedPet({ id: "history-pet", lifecycleLocked: false });
    await submitApplicationTransaction(userDb(), { petId: "history-pet" });
    const historyPet = await getDoc(doc(adminDb(), "pets", "history-pet"));
    assert.equal(historyPet.data().lifecycleLocked, true);
    await assertFails(deleteDoc(doc(adminDb(), "pets", "history-pet")));
  });

  for (const status of ["reserved", "adopted"]) {
    test(`prevents deleting a ${status} pet even if its lifecycle lock is false`, async () => {
      await seedPet({ id: `${status}-pet`, status, lifecycleLocked: false });
      await assertFails(deleteDoc(doc(adminDb(), "pets", `${status}-pet`)));
    });
  }

  test("prevents deleting a pet with an active adoption reference", async () => {
    await seedPet({ id: "active-adoption-pet", lifecycleLocked: false });
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "pets", "active-adoption-pet"), {
        activeAdoptionId: "active-adoption"
      });
    });
    await assertFails(deleteDoc(doc(adminDb(), "pets", "active-adoption-pet")));
  });

  test("does not allow the permanent lifecycle lock to be cleared", async () => {
    await assertFails(updateDoc(doc(adminDb(), "pets", PET_ID), {
      lifecycleLocked: false,
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects manually creating reserved or adopted public listings", async () => {
    for (const status of ["reserved", "adopted"]) {
      await assertFails(setDoc(doc(adminDb(), "pets", `manual-${status}`), {
        name: "Manual lifecycle pet",
        status,
        adoptionStatus: status,
        activeAdoptionId: null,
        reservedAt: null,
        adoptedAt: null,
        lifecycleLocked: false
      }));
    }
  });

  test("rejects unknown pet statuses on create and transition", async () => {
    await assertFails(setDoc(doc(adminDb(), "pets", "unknown-status-pet"), {
      name: "Unknown status pet",
      status: "fostered",
      adoptionStatus: "fostered",
      activeAdoptionId: null,
      reservedAt: null,
      adoptedAt: null,
      lifecycleLocked: false
    }));
    await assertFails(updateDoc(doc(adminDb(), "pets", PET_ID), {
      status: "fostered",
      adoptionStatus: "fostered",
      updatedAt: serverTimestamp()
    }));
    assert.equal((await getDoc(doc(adminDb(), "pets", PET_ID))).data().status, "available");
  });

  test("allows an admin to create an unlocked ordinary public listing", async () => {
    await assertSucceeds(setDoc(doc(adminDb(), "pets", "new-available-pet"), {
      name: "New pet",
      status: "available",
      adoptionStatus: "available",
      activeAdoptionId: null,
      reservedAt: null,
      adoptedAt: null,
      lifecycleLocked: false
    }));
  });
});

describe("notification read updates", () => {
  async function seedNotification(id = "adopter-notification", overrides = {}) {
    const ref = doc(adminDb(), "notifications", id);
    await setDoc(ref, validNotification(overrides));
    return ref;
  }

  test("allows an adopter to mark their own adopter-visible unread notification read", async () => {
    await seedNotification();
    const ref = doc(userDb(), "notifications", "adopter-notification");

    await assertSucceeds(updateDoc(ref, {
      status: "read",
      updatedAt: serverTimestamp()
    }));

    const notification = await getDoc(ref);
    assert.equal(notification.data().status, "read");
    assert.equal(notification.data().title, "Application Updated");
    assert.equal(notification.data().userId, USER_ID);
  });

  test("preserves mark-read support for existing adopter notifications without an audience field", async () => {
    const legacy = validNotification();
    delete legacy.audience;
    await seedNotification("legacy-adopter-notification", legacy);

    await assertSucceeds(updateDoc(doc(userDb(), "notifications", "legacy-adopter-notification"), {
      status: "read",
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects unauthenticated and non-owner notification updates", async () => {
    await seedNotification();
    const update = { status: "read", updatedAt: serverTimestamp() };

    await assertFails(updateDoc(
      doc(testEnv.unauthenticatedContext().firestore(), "notifications", "adopter-notification"),
      update
    ));
    await assertFails(updateDoc(
      doc(userDb(OTHER_USER_ID), "notifications", "adopter-notification"),
      update
    ));
  });

  test("rejects adopter edits to notification identity, content, audience, ownership, and related IDs", async () => {
    await seedNotification();
    const ref = doc(userDb(), "notifications", "adopter-notification");
    const protectedChanges = [
      { userId: OTHER_USER_ID },
      { audience: "admin" },
      { title: "Forged title" },
      { message: "Forged content" },
      { type: "message" },
      { applicationId: "another-application" },
      { petId: "another-pet" },
      { createdAt: serverTimestamp() },
      { arbitraryField: true }
    ];

    for (const change of protectedChanges) {
      await assertFails(updateDoc(ref, {
        status: "read",
        updatedAt: serverTimestamp(),
        ...change
      }));
    }
  });

  test("rejects updates to admin-audience notifications even when userId matches", async () => {
    await seedNotification("admin-audience-notification", { audience: "admin" });

    await assertFails(updateDoc(doc(userDb(), "notifications", "admin-audience-notification"), {
      status: "read",
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects invalid status transitions and client-controlled read timestamps", async () => {
    await seedNotification();
    const ref = doc(userDb(), "notifications", "adopter-notification");

    await assertFails(updateDoc(ref, { status: "archived", updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { status: "read", updatedAt: Timestamp.fromMillis(1) }));
    await assertFails(updateDoc(ref, { updatedAt: serverTimestamp() }));

    await seedNotification("already-read", { status: "read" });
    await assertFails(updateDoc(doc(userDb(), "notifications", "already-read"), {
      status: "unread",
      updatedAt: serverTimestamp()
    }));
  });

  test("preserves authorized admin notification updates", async () => {
    await seedNotification();
    const ref = doc(adminDb(), "notifications", "adopter-notification");

    await assertSucceeds(updateDoc(ref, {
      title: "Corrected Shelter Update",
      updatedAt: serverTimestamp()
    }));
  });
});

describe("message ownership and sender authorization", () => {
  test("allows an adopter to create a genuine message in their own conversation", async () => {
    await assertSucceeds(setDoc(
      doc(userDb(), "messages", "user-message"),
      validMessage()
    ));

    const message = await getDoc(doc(userDb(), "messages", "user-message"));
    assert.equal(message.data().userId, USER_ID);
    assert.equal(message.data().senderId, USER_ID);
    assert.equal(message.data().senderRole, "user");
    assert.ok(message.data().createdAt instanceof Timestamp);
  });

  test("rejects an adopter impersonating an admin role", async () => {
    await assertFails(setDoc(
      doc(userDb(), "messages", "forged-role"),
      validMessage({ senderRole: "admin" })
    ));
  });

  test("rejects an adopter forging an admin or another user senderId", async () => {
    for (const senderId of [ADMIN_ID, OTHER_USER_ID]) {
      await assertFails(setDoc(
        doc(userDb(), "messages", `forged-sender-${senderId}`),
        validMessage({ senderId })
      ));
    }
  });

  test("allows an authenticated admin to create a genuine shelter reply", async () => {
    await assertSucceeds(setDoc(
      doc(adminDb(), "messages", "admin-reply"),
      validMessage({
        senderId: ADMIN_ID,
        senderRole: "admin",
        senderName: "Shelter Admin",
        message: "Your application is under review."
      })
    ));
  });

  test("requires an admin reply senderId to match the authenticated admin", async () => {
    await assertFails(setDoc(
      doc(adminDb(), "messages", "admin-forged-sender"),
      validMessage({
        senderId: USER_ID,
        senderRole: "admin",
        senderName: "Shelter Admin"
      })
    ));
  });

  test("rejects a non-admin account creating a shelter reply", async () => {
    await assertFails(setDoc(
      doc(userDb(OTHER_USER_ID), "messages", "fake-admin-reply"),
      validMessage({
        userId: USER_ID,
        senderId: OTHER_USER_ID,
        senderRole: "admin"
      })
    ));
  });

  test("allows an adopter to read only their own conversation", async () => {
    await setDoc(doc(adminDb(), "messages", "alice-reply"), validMessage({
      senderId: ADMIN_ID,
      senderRole: "admin"
    }));
    await setDoc(doc(adminDb(), "messages", "other-reply"), validMessage({
      userId: OTHER_USER_ID,
      senderId: ADMIN_ID,
      senderRole: "admin"
    }));

    await assertSucceeds(getDoc(doc(userDb(), "messages", "alice-reply")));
    await assertFails(getDoc(doc(userDb(), "messages", "other-reply")));
  });

  test("denies unauthenticated message creation and reads", async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(setDoc(doc(db, "messages", "anonymous"), validMessage()));

    await setDoc(doc(adminDb(), "messages", "private-reply"), validMessage({
      senderId: ADMIN_ID,
      senderRole: "admin"
    }));
    await assertFails(getDoc(doc(db, "messages", "private-reply")));
  });

  test("prevents an adopter from editing or deleting a shelter reply", async () => {
    const messageRef = doc(adminDb(), "messages", "immutable-admin-reply");
    await setDoc(messageRef, validMessage({
      senderId: ADMIN_ID,
      senderRole: "admin",
      message: "Your application is still under review."
    }));

    const adopterRef = doc(userDb(), "messages", "immutable-admin-reply");
    await assertFails(updateDoc(adopterRef, { message: "Your application has been approved." }));
    await assertFails(deleteDoc(adopterRef));
  });

  test("prevents an adopter from editing or deleting their own sent message", async () => {
    const messageRef = doc(userDb(), "messages", "immutable-user-message");
    await setDoc(messageRef, validMessage());
    await assertFails(updateDoc(messageRef, { message: "Different text" }));
    await assertFails(deleteDoc(messageRef));
  });

  test("prevents admins from rewriting message history or sender identity", async () => {
    const messageRef = doc(adminDb(), "messages", "admin-history");
    await setDoc(messageRef, validMessage({
      senderId: ADMIN_ID,
      senderRole: "admin"
    }));

    await assertFails(updateDoc(messageRef, { senderId: OTHER_USER_ID }));
    await assertFails(updateDoc(messageRef, { senderRole: "user" }));
    await assertFails(updateDoc(messageRef, { userId: OTHER_USER_ID }));
    await assertFails(updateDoc(messageRef, { createdAt: serverTimestamp() }));
    await assertFails(deleteDoc(messageRef));
  });

  test("rejects forged timestamps, invalid roles, invalid content, and unexpected fields", async () => {
    const attempts = [
      validMessage({ createdAt: Timestamp.fromMillis(1) }),
      validMessage({ updatedAt: Timestamp.fromMillis(1) }),
      validMessage({ senderRole: "staff" }),
      validMessage({ userId: 42 }),
      validMessage({ senderId: 42 }),
      validMessage({ message: 42 }),
      validMessage({ message: "" }),
      validMessage({ message: "x".repeat(2001) }),
      validMessage({ official: true })
    ];

    for (const [index, data] of attempts.entries()) {
      await assertFails(setDoc(doc(userDb(), "messages", `invalid-${index}`), data));
    }
  });

  test("validates that a linked application belongs to the conversation owner", async () => {
    await createValidApplication();
    await assertSucceeds(setDoc(doc(userDb(), "messages", "linked-message"), validMessage({
      applicationId: applicationId(),
      applicationStatus: "pending",
      petId: PET_ID,
      petName: "Milo",
      applicantName: "Alex Adopter",
      applicantEmail: "alex@example.test"
    })));

    await assertFails(setDoc(doc(userDb(OTHER_USER_ID), "messages", "wrong-linked-message"), validMessage({
      userId: OTHER_USER_ID,
      senderId: OTHER_USER_ID,
      applicationId: applicationId(),
      applicationStatus: "pending",
      petId: PET_ID,
      petName: "Milo",
      applicantName: "Other Adopter",
      applicantEmail: "other@example.test"
    })));
  });

  test("keeps legacy messages readable but read-only", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "messages", "legacy-message"), {
        userId: USER_ID,
        subject: "Historical conversation",
        message: "Original adopter message",
        reply: "Historical shelter reply",
        role: "user",
        createdAt: Timestamp.now()
      });
    });

    await assertSucceeds(getDoc(doc(userDb(), "messages", "legacy-message")));
    await assertSucceeds(getDoc(doc(adminDb(), "messages", "legacy-message")));
    await assertFails(updateDoc(doc(userDb(), "messages", "legacy-message"), { reply: "Changed reply" }));
    await assertFails(deleteDoc(doc(adminDb(), "messages", "legacy-message")));
  });
});

describe("application creation", () => {
  test("allows an ownership-scoped duplicate preflight query when no application exists", async () => {
    const snapshot = await assertSucceeds(getDocs(query(
      collection(userDb(), "applications"),
      where("userId", "==", USER_ID)
    )));
    assert.equal(snapshot.empty, true);
  });

  test("new application UX allows an authenticated adopter to create one valid pending application", async () => {
    const ref = doc(userDb(), "applications", applicationId());

    await assertSucceeds(setDoc(ref, validApplication()));

    const snapshot = await assertSucceeds(getDoc(ref));
    assert.equal(snapshot.data().status, "pending");
  });

  test("rejects unauthenticated creation", async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(setDoc(doc(db, "applications", applicationId()), validApplication()));
  });

  test("rejects a userId or applicantId that does not match the caller", async () => {
    await assertFails(setDoc(
      doc(userDb(), "applications", applicationId()),
      validApplication({ userId: OTHER_USER_ID, applicantId: OTHER_USER_ID })
    ));
  });

  for (const status of ["approved", "rejected", "reviewing", "invalid-status"]) {
    test(`rejects initial status ${status}`, async () => {
      await assertFails(setDoc(
        doc(userDb(), "applications", applicationId()),
        validApplication({ status })
      ));
    });
  }

  test("rejects missing required fields", async () => {
    const application = validApplication();
    delete application.carePlan;

    await assertFails(setDoc(
      doc(userDb(), "applications", applicationId()),
      application
    ));
  });

  test("new application UX rejects legacy initial Home Visit scheduling fields", async () => {
    await assertFails(setDoc(
      doc(userDb(), "applications", applicationId()),
      validApplication({ preferredVisitDays: ["Saturday"] })
    ));
  });

  test("rejects a nonexistent pet", async () => {
    const missingPetId = "missing-pet";
    await assertFails(setDoc(
      doc(userDb(), "applications", applicationId(USER_ID, missingPetId)),
      validApplication({ petId: missingPetId })
    ));
  });

  for (const status of ["reserved", "adopted", "unavailable", "inactive", "archived", "pending"]) {
    test(`rejects a pet whose status is ${status}`, async () => {
      await seedPet({ status });
      await assertFails(setDoc(
        doc(userDb(), "applications", applicationId()),
        validApplication()
      ));
    });
  }

  test("rejects a valid-looking direct write when adoption state is reserved", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "pets", PET_ID), {
        status: "available",
        adoptionStatus: "reserved",
        activeAdoptionId: "another-application"
      });
    });
    await assertFails(setDoc(
      doc(userDb(), "applications", applicationId()),
      validApplication()
    ));
  });

  for (const status of ["unavailable", "reserved", "adopted"]) {
    test(`transactional submission rejects a pet that became ${status} after the form opened`, async () => {
      const stalePagePet = await getDoc(doc(userDb(), "pets", PET_ID));
      assert.equal(stalePagePet.data().status, "available");
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await updateDoc(doc(context.firestore(), "pets", PET_ID), {
          status,
          adoptionStatus: status,
          activeAdoptionId: ["reserved", "adopted"].includes(status) ? "approved-application" : null
        });
      });

      await assert.rejects(submitApplicationTransaction(userDb()));
      await testEnv.withSecurityRulesDisabled(async (context) => {
        assert.equal((await getDoc(doc(context.firestore(), "applications", applicationId()))).exists(), false);
      });
    });
  }

  test("reservation winning a race forces the application transaction to retry and fail", async () => {
    let releaseFirstAttempt;
    let signalFirstRead;
    const firstRead = new Promise((resolve) => { signalFirstRead = resolve; });
    const reservationCommitted = new Promise((resolve) => { releaseFirstAttempt = resolve; });

    const submission = submitApplicationTransaction(userDb(), {
      onFirstRead: async () => {
        signalFirstRead();
        await reservationCommitted;
      }
    });
    await firstRead;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "pets", PET_ID), {
        status: "reserved",
        adoptionStatus: "reserved",
        activeAdoptionId: "approved-application"
      });
    });
    releaseFirstAttempt();

    await assert.rejects(submission);
    await testEnv.withSecurityRulesDisabled(async (context) => {
      assert.equal((await getDoc(doc(context.firestore(), "applications", applicationId()))).exists(), false);
    });
  });

  test("transactional creation preserves deterministic duplicate prevention", async () => {
    await assert.doesNotReject(submitApplicationTransaction(userDb()));
    await assert.rejects(submitApplicationTransaction(userDb()));
    assert.equal((await getDoc(doc(userDb(), "applications", applicationId()))).exists(), true);
  });

  test("concurrent duplicate submissions create exactly one application", async () => {
    const outcomes = await Promise.allSettled([
      submitApplicationTransaction(userDb()),
      submitApplicationTransaction(userDb())
    ]);

    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);
    const applications = await getDocs(query(
      collection(userDb(), "applications"),
      where("userId", "==", USER_ID)
    ));
    assert.equal(applications.size, 1);
    assert.equal(applications.docs[0].id, applicationId());
  });

  test("rejects duplicate submissions for the same user and pet", async () => {
    const ref = doc(userDb(), "applications", applicationId());
    await assertSucceeds(setDoc(ref, validApplication()));
    await assertFails(setDoc(ref, validApplication()));
  });

  test("rejects arbitrary unexpected fields", async () => {
    await assertFails(setDoc(
      doc(userDb(), "applications", applicationId()),
      validApplication({ isPriority: true })
    ));
  });

  test("rejects a client-selected timestamp", async () => {
    await assertFails(setDoc(
      doc(userDb(), "applications", applicationId()),
      validApplication({ createdAt: new Date("2020-01-01T00:00:00Z") })
    ));
  });
});

describe("application record permanence", () => {
  test("rejects adopter deletion of their own application", async () => {
    await createValidApplication();
    const ref = doc(userDb(), "applications", applicationId());

    await assertFails(deleteDoc(ref));
    assert.equal((await getDoc(ref)).exists(), true);
  });

  test("rejects admin deletion of an application audit record", async () => {
    await createValidApplication();
    const ref = doc(adminDb(), "applications", applicationId());

    await assertFails(deleteDoc(ref));
    assert.equal((await getDoc(ref)).exists(), true);
  });
});

describe("application workflow updates", () => {
  beforeEach(async () => {
    await createValidApplication();
  });

  test("allows an authorized admin to perform legitimate status transitions", async () => {
    const db = adminDb();
    const ref = doc(db, "applications", applicationId());
    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));

    await assertSucceeds(markApplicationReviewing(db));
    await assertSucceeds(scheduleVisitBatch(db));
    await assertSucceeds(completeVisitBatch(db));

    const batch = writeBatch(db);
    batch.update(ref, {
      status: "approved",
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "pets", PET_ID), {
      status: "reserved",
      adoptionStatus: "reserved",
      activeAdoptionId: applicationId(),
      reservedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.set(doc(db, "adoptions", applicationId()), {
      applicationId: applicationId(),
      petId: PET_ID,
      adopterId: USER_ID,
      approvalDate: serverTimestamp(),
      handoverDate: null,
      status: "pending_handover",
      completedAt: null,
      completedBy: null,
      cancelledAt: null,
      cancelledBy: null,
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "applications", competingId), {
      ...rejectionFields("Another applicant was selected for this pet."),
      closedReason: "Another application for this pet was approved.",
    });
    await assertSucceeds(batch.commit());

    const pet = await getDoc(doc(db, "pets", PET_ID));
    const adoption = await getDoc(doc(db, "adoptions", applicationId()));
    assert.equal(pet.data().status, "reserved");
    assert.notEqual(pet.data().status, "adopted");
    assert.equal(adoption.data().status, "pending_handover");
    assert.equal(adoption.data().completedAt, null);
    const competingApplication = await getDoc(doc(db, "applications", competingId));
    assert.equal(competingApplication.data().status, "rejected");
    assert.equal(competingApplication.data().rejectionReason, "Another applicant was selected for this pet.");
    assert.equal(competingApplication.data().rejectedBy, ADMIN_ID);
    assert.ok(competingApplication.data().rejectedAt instanceof Timestamp);
    const allApplications = await getDocs(query(collection(db, "applications"), where("petId", "==", PET_ID)));
    const allAdoptions = await getDocs(collection(db, "adoptions"));
    assert.equal(allApplications.docs.filter((item) => item.data().status === "approved").length, 1);
    assert.equal(allAdoptions.docs.filter((item) => item.data().status === "pending_handover").length, 1);
  });

  test("rejects an ordinary adopter changing protected workflow status", async () => {
    await assertFails(updateDoc(
      doc(userDb(), "applications", applicationId()),
      { status: "approved", updatedAt: serverTimestamp() }
    ));
  });

  test("rejects skipping from pending directly to cancelled", async () => {
    const ref = doc(adminDb(), "applications", applicationId());
    await assertFails(updateDoc(ref, {
      status: "cancelled",
      updatedAt: serverTimestamp()
    }));
    assert.equal((await getDoc(ref)).data().status, "pending");
  });

  test("rejects an ordinary adopter changing userId", async () => {
    await assertFails(updateDoc(
      doc(userDb(), "applications", applicationId()),
      { userId: OTHER_USER_ID, updatedAt: serverTimestamp() }
    ));
  });

  test("rejects an ordinary adopter changing petId", async () => {
    await assertFails(updateDoc(
      doc(userDb(), "applications", applicationId()),
      { petId: "another-pet", updatedAt: serverTimestamp() }
    ));
  });

  test("rejects an admin skipping required workflow steps", async () => {
    await assertFails(updateDoc(
      doc(adminDb(), "applications", applicationId()),
      { status: "approved", updatedAt: serverTimestamp() }
    ));
  });

  test("rejects an admin changing application identity fields", async () => {
    await assertFails(updateDoc(
      doc(adminDb(), "applications", applicationId()),
      { petId: "another-pet", updatedAt: serverTimestamp() }
    ));
  });

  test("rejects direct approval without the matching pet reservation and adoption record", async () => {
    const db = adminDb();
    const ref = doc(db, "applications", applicationId());
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    await completeVisitBatch(db);

    await assertFails(updateDoc(ref, {
      status: "approved",
      updatedAt: serverTimestamp()
    }));
  });

  test("rolls back every approval write when one competing transition is invalid", async () => {
    const db = adminDb();
    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    await completeVisitBatch(db);

    const batch = writeBatch(db);
    batch.update(doc(db, "applications", applicationId()), {
      status: "approved",
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "pets", PET_ID), {
      status: "reserved",
      adoptionStatus: "reserved",
      activeAdoptionId: applicationId(),
      reservedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.set(doc(db, "adoptions", applicationId()), {
      applicationId: applicationId(),
      petId: PET_ID,
      adopterId: USER_ID,
      approvalDate: serverTimestamp(),
      handoverDate: null,
      status: "pending_handover",
      completedAt: null,
      completedBy: null,
      cancelledAt: null,
      cancelledBy: null,
      updatedAt: serverTimestamp()
    });
    // This invalid pending -> approved transition forces the entire batch to fail.
    batch.update(doc(db, "applications", competingId), {
      status: "approved",
      updatedAt: serverTimestamp()
    });
    await assertFails(batch.commit());

    assert.equal((await getDoc(doc(db, "applications", applicationId()))).data().status, "visit completed");
    assert.equal((await getDoc(doc(db, "applications", competingId))).data().status, "pending");
    assert.equal((await getDoc(doc(db, "pets", PET_ID))).data().status, "available");
    assert.equal((await getDoc(doc(db, "adoptions", applicationId()))).exists(), false);
  });

  test("allows only one of two concurrent competing approvals to commit", async () => {
    const db = adminDb();
    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db, { slotId: visitSlotId("first") });
    await completeVisitBatch(db, { slotId: visitSlotId("first") });
    await markApplicationReviewing(db, competingId);
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("second") });
    await completeVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("second") });

    function approvalBatch(selectedUserId, rejectedUserId) {
      const selectedId = applicationId(selectedUserId);
      const rejectedId = applicationId(rejectedUserId);
      const batch = writeBatch(db);
      batch.update(doc(db, "applications", selectedId), {
        status: "approved",
        updatedAt: serverTimestamp()
      });
      batch.update(doc(db, "applications", rejectedId), {
        ...rejectionFields("Another applicant was selected for this pet."),
        closedReason: "Another application for this pet was approved.",
      });
      batch.update(doc(db, "pets", PET_ID), {
        status: "reserved",
        adoptionStatus: "reserved",
        activeAdoptionId: selectedId,
        reservedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      batch.set(doc(db, "adoptions", selectedId), {
        applicationId: selectedId,
        petId: PET_ID,
        adopterId: selectedUserId,
        approvalDate: serverTimestamp(),
        handoverDate: null,
        status: "pending_handover",
        completedAt: null,
        completedBy: null,
        cancelledAt: null,
        cancelledBy: null,
        updatedAt: serverTimestamp()
      });
      return batch;
    }

    const results = await Promise.allSettled([
      approvalBatch(USER_ID, OTHER_USER_ID).commit(),
      approvalBatch(OTHER_USER_ID, USER_ID).commit()
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);

    const applications = await getDocs(query(collection(db, "applications"), where("petId", "==", PET_ID)));
    const adoptions = await getDocs(collection(db, "adoptions"));
    const pet = await getDoc(doc(db, "pets", PET_ID));
    const approved = applications.docs.filter((item) => item.data().status === "approved");
    assert.equal(approved.length, 1);
    assert.equal(adoptions.size, 1);
    assert.equal(pet.data().activeAdoptionId, approved[0].id);
  });
});

describe("approval cleanup of competing visits", () => {
  async function prepareSelectedApplication(db) {
    await createValidApplication();
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db, { slotId: visitSlotId("primary") });
    await completeVisitBatch(db, { slotId: visitSlotId("primary") });
  }

  test("atomically rejects one competitor, cancels its visit, audits the cancellation, and releases its slot", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    await createApplicationFor(OTHER_USER_ID);
    await markApplicationReviewing(db, applicationId(OTHER_USER_ID));
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("first") });

    await assertSucceeds(automaticApprovalBatch(db, {
      competitors: [{ userId: OTHER_USER_ID, appointmentStatus: "scheduled", slotId: visitSlotId("first") }]
    }).commit());

    const selected = await getDoc(doc(db, "applications", applicationId()));
    const competitor = await getDoc(doc(db, "applications", applicationId(OTHER_USER_ID)));
    const appointment = await getDoc(doc(db, "appointments", appointmentId(OTHER_USER_ID)));
    assert.equal(selected.data().status, "approved");
    assert.equal((await getDoc(doc(db, "pets", PET_ID))).data().status, "reserved");
    assert.equal((await getDoc(doc(db, "adoptions", applicationId()))).data().status, "pending_handover");
    assert.equal(competitor.data().status, "rejected");
    assert.equal(appointment.data().status, "cancelled");
    assert.equal(appointment.data().cancelledBy, ADMIN_ID);
    assert.equal(appointment.data().cancellationReason, "Pet reserved for another applicant.");
    assert.ok(appointment.data().cancelledAt instanceof Timestamp);
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("first")))).exists(), false);
  });

  test("cancels every active competing visit while preserving the selected completed visit", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    for (const [userId, slotName] of [[OTHER_USER_ID, "first"], [THIRD_USER_ID, "second"]]) {
      await createApplicationFor(userId);
      await markApplicationReviewing(db, applicationId(userId));
      await scheduleVisitBatch(db, { userId, slotId: visitSlotId(slotName) });
    }

    await assertSucceeds(automaticApprovalBatch(db, {
      competitors: [
        { userId: OTHER_USER_ID, appointmentStatus: "scheduled", slotId: visitSlotId("first") },
        { userId: THIRD_USER_ID, appointmentStatus: "scheduled", slotId: visitSlotId("second") }
      ]
    }).commit());

    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).data().status, "completed");
    for (const [userId, slotName] of [[OTHER_USER_ID, "first"], [THIRD_USER_ID, "second"]]) {
      assert.equal((await getDoc(doc(db, "applications", applicationId(userId)))).data().status, "rejected");
      assert.equal((await getDoc(doc(db, "appointments", appointmentId(userId)))).data().status, "cancelled");
      assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId(slotName)))).exists(), false);
    }
  });

  test("preserves a completed competing visit as history while rejecting its application", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    await createApplicationFor(OTHER_USER_ID);
    await markApplicationReviewing(db, applicationId(OTHER_USER_ID));
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("first") });
    await completeVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("first") });

    await assertSucceeds(automaticApprovalBatch(db, {
      competitors: [{ userId: OTHER_USER_ID, appointmentStatus: "completed" }]
    }).commit());

    assert.equal((await getDoc(doc(db, "applications", applicationId(OTHER_USER_ID)))).data().status, "rejected");
    const appointment = await getDoc(doc(db, "appointments", appointmentId(OTHER_USER_ID)));
    assert.equal(appointment.data().status, "completed");
    assert.equal(appointment.data().cancelledAt, undefined);
  });

  test("rejects a competitor without an appointment without failing approval", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    await createApplicationFor(OTHER_USER_ID);

    await assertSucceeds(automaticApprovalBatch(db, {
      competitors: [{ userId: OTHER_USER_ID }]
    }).commit());

    assert.equal((await getDoc(doc(db, "applications", applicationId(OTHER_USER_ID)))).data().status, "rejected");
    assert.equal((await getDoc(doc(db, "appointments", appointmentId(OTHER_USER_ID)))).exists(), false);
  });

  test("closes a pending reschedule request when approval cancels the competing visit", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    await createApplicationFor(OTHER_USER_ID);
    await markApplicationReviewing(db, applicationId(OTHER_USER_ID));
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("first") });
    await updateDoc(doc(userDb(OTHER_USER_ID), "appointments", appointmentId(OTHER_USER_ID)), {
      status: "reschedule requested",
      requestType: "reschedule",
      requestStatus: "pending",
      requestNote: "Please move this visit.",
      requestedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    await assertSucceeds(automaticApprovalBatch(db, {
      competitors: [{ userId: OTHER_USER_ID, appointmentStatus: "reschedule requested", slotId: visitSlotId("first") }]
    }).commit());

    const appointment = await getDoc(doc(db, "appointments", appointmentId(OTHER_USER_ID)));
    assert.equal(appointment.data().status, "cancelled");
    assert.equal(appointment.data().requestStatus, "closed");
    assert.ok(appointment.data().requestResolvedAt instanceof Timestamp);
  });

  test("rules reject approval that closes a scheduled competitor without cancelling its appointment and slot", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    await createApplicationFor(OTHER_USER_ID);
    await markApplicationReviewing(db, applicationId(OTHER_USER_ID));
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("first") });

    const incomplete = automaticApprovalBatch(db, { competitors: [] });
    incomplete.update(doc(db, "applications", applicationId(OTHER_USER_ID)), {
      ...rejectionFields("Another applicant was selected for this pet."),
      closedReason: "Another application for this pet was approved.",
      activeAppointmentId: appointmentId(OTHER_USER_ID)
    });
    await assertFails(incomplete.commit());

    assert.equal((await getDoc(doc(db, "pets", PET_ID))).data().status, "available");
    assert.equal((await getDoc(doc(db, "applications", applicationId()))).data().status, "visit completed");
    assert.equal((await getDoc(doc(db, "appointments", appointmentId(OTHER_USER_ID)))).data().status, "scheduled");
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("first")))).exists(), true);
  });

  test("rules require trusted cancellation audit metadata for automatic competing closure", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    await createApplicationFor(OTHER_USER_ID);
    await markApplicationReviewing(db, applicationId(OTHER_USER_ID));
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("first") });

    const incomplete = automaticApprovalBatch(db, { competitors: [] });
    incomplete.update(doc(db, "applications", applicationId(OTHER_USER_ID)), {
      ...rejectionFields("Another applicant was selected for this pet."),
      closedReason: "Another application for this pet was approved.",
      activeAppointmentId: appointmentId(OTHER_USER_ID)
    });
    incomplete.update(doc(db, "appointments", appointmentId(OTHER_USER_ID)), {
      status: "cancelled",
      updatedAt: serverTimestamp()
    });
    incomplete.delete(doc(db, "visitSlots", visitSlotId("first")));
    await assertFails(incomplete.commit());
  });

  test("concurrent competing reschedule and approval end in one valid workflow state", async () => {
    const db = adminDb();
    await prepareSelectedApplication(db);
    await createApplicationFor(OTHER_USER_ID);
    await markApplicationReviewing(db, applicationId(OTHER_USER_ID));
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("first") });
    await updateDoc(doc(userDb(OTHER_USER_ID), "appointments", appointmentId(OTHER_USER_ID)), {
      status: "reschedule requested",
      requestType: "reschedule",
      requestStatus: "pending",
      requestNote: "Please move this visit.",
      requestedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    const outcomes = await Promise.allSettled([
      automaticApprovalBatch(db, {
        competitors: [{ userId: OTHER_USER_ID, appointmentStatus: "reschedule requested", slotId: visitSlotId("first") }]
      }).commit(),
      rescheduleVisitTransaction(adminDb(), {
        userId: OTHER_USER_ID,
        newSlotId: visitSlotId("later")
      })
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);

    const application = await getDoc(doc(db, "applications", applicationId(OTHER_USER_ID)));
    const appointment = await getDoc(doc(db, "appointments", appointmentId(OTHER_USER_ID)));
    const pet = await getDoc(doc(db, "pets", PET_ID));
    if (pet.data().status === "reserved") {
      assert.equal(application.data().status, "rejected");
      assert.equal(appointment.data().status, "cancelled");
      assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("first")))).exists(), false);
      assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("later")))).exists(), false);
    } else {
      assert.equal(pet.data().status, "available");
      assert.equal(application.data().status, "visit scheduled");
      assert.equal(appointment.data().status, "scheduled");
      assert.equal(appointment.data().slotId, visitSlotId("later"));
      assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("later")))).data().appointmentId, appointmentId(OTHER_USER_ID));
    }
  });
});

describe("application rejection audit", () => {
  test("records a required adopter-visible reason and trusted admin audit fields", async () => {
    await createValidApplication();
    await markApplicationReviewing(adminDb());
    const ref = doc(adminDb(), "applications", applicationId());
    await assertSucceeds(updateDoc(ref, rejectionFields("Current housing setup is not suitable for this pet.")));

    const application = await getDoc(ref);
    assert.equal(application.data().status, "rejected");
    assert.equal(application.data().rejectionReason, "Current housing setup is not suitable for this pet.");
    assert.equal(application.data().rejectedBy, ADMIN_ID);
    assert.ok(application.data().rejectedAt instanceof Timestamp);
  });

  test("accepts a concise reason and rejects missing, whitespace-only, or overlong reasons", async () => {
    await createValidApplication();
    const ref = doc(adminDb(), "applications", applicationId());
    await assertFails(updateDoc(ref, rejectionFields("")));
    await assertFails(updateDoc(ref, rejectionFields("   \n\t")));
    await assertFails(updateDoc(ref, rejectionFields("x".repeat(301))));
    await assertSucceeds(updateDoc(ref, rejectionFields("x".repeat(300))));
  });

  test("rejects unauthorized decisions and forged rejection audit values", async () => {
    await createValidApplication();
    await assertFails(updateDoc(
      doc(userDb(), "applications", applicationId()),
      rejectionFields("I rejected my own application.", USER_ID)
    ));
    await assertFails(updateDoc(
      doc(adminDb(), "applications", applicationId()),
      rejectionFields("Valid reason, forged actor.", OTHER_USER_ID)
    ));
    await assertFails(updateDoc(doc(adminDb(), "applications", applicationId()), {
      status: "rejected",
      rejectionReason: "Valid reason, forged date.",
      rejectedAt: Timestamp.fromDate(new Date("2000-01-01T00:00:00Z")),
      rejectedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    }));
  });

  test("makes rejection metadata immutable to adopters after the decision", async () => {
    await createValidApplication();
    const adminRef = doc(adminDb(), "applications", applicationId());
    await assertSucceeds(updateDoc(adminRef, rejectionFields("Original public reason.")));
    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), {
      rejectionReason: "Changed by adopter",
      rejectedAt: serverTimestamp(),
      rejectedBy: USER_ID,
      updatedAt: serverTimestamp()
    }));
    assert.equal((await getDoc(adminRef)).data().rejectionReason, "Original public reason.");
  });

  test("does not permit admins to rewrite rejection metadata after the decision", async () => {
    await createValidApplication();
    const ref = doc(adminDb(), "applications", applicationId());
    await assertSucceeds(updateDoc(ref, rejectionFields("Original public reason.")));
    await assertFails(updateDoc(ref, {
      rejectionReason: "Rewritten reason",
      rejectedAt: serverTimestamp(),
      rejectedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    }));
    assert.equal((await getDoc(ref)).data().rejectionReason, "Original public reason.");
  });

  test("rejects the ordinary rejection transition after approval", async () => {
    await seedPendingHandover();
    await assertFails(updateDoc(
      doc(adminDb(), "applications", applicationId()),
      rejectionFields("This should use adoption cancellation instead.")
    ));
  });

  test("stores an HTML-looking rejection reason as literal Firestore text", async () => {
    await createValidApplication();
    const payload = '<img src=x onerror="alert(1)">';
    const ref = doc(adminDb(), "applications", applicationId());
    await assertSucceeds(updateDoc(ref, rejectionFields(payload)));
    assert.equal((await getDoc(ref)).data().rejectionReason, payload);
  });

  test("approval and rejection racing on one completed application leave one consistent result", async () => {
    await createValidApplication();
    const admin = adminDb();
    await markApplicationReviewing(admin);
    await scheduleVisitBatch(admin);
    await completeVisitBatch(admin);

    const approval = writeBatch(admin);
    approval.update(doc(admin, "applications", applicationId()), {
      status: "approved",
      updatedAt: serverTimestamp()
    });
    approval.update(doc(admin, "pets", PET_ID), {
      status: "reserved",
      adoptionStatus: "reserved",
      activeAdoptionId: applicationId(),
      reservedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    approval.set(doc(admin, "adoptions", applicationId()), {
      applicationId: applicationId(),
      petId: PET_ID,
      adopterId: USER_ID,
      approvalDate: serverTimestamp(),
      handoverDate: null,
      status: "pending_handover",
      completedAt: null,
      completedBy: null,
      cancelledAt: null,
      cancelledBy: null,
      updatedAt: serverTimestamp()
    });

    const outcomes = await Promise.allSettled([
      approval.commit(),
      updateDoc(doc(admin, "applications", applicationId()), rejectionFields("The application did not meet the final requirements."))
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);

    const application = await getDoc(doc(admin, "applications", applicationId()));
    const pet = await getDoc(doc(admin, "pets", PET_ID));
    const adoption = await getDoc(doc(admin, "adoptions", applicationId()));
    if (application.data().status === "approved") {
      assert.equal(pet.data().status, "reserved");
      assert.equal(adoption.data().status, "pending_handover");
    } else {
      assert.equal(application.data().status, "rejected");
      assert.equal(pet.data().status, "available");
      assert.equal(adoption.exists(), false);
    }
  });
});

describe("adopter application withdrawal", () => {
  test("requires a meaningful withdrawal reason", async () => {
    await createValidApplication();
    const ref = doc(userDb(), "applications", applicationId());
    await assertFails(updateDoc(ref, withdrawalFields("")));
    await assertFails(updateDoc(ref, withdrawalFields("   ")));
  });

  test("allows an adopter to withdraw their pending application with a trusted timestamp", async () => {
    await createValidApplication();
    const adopter = userDb();
    const ref = doc(adopter, "applications", applicationId());
    await assertSucceeds(withdrawApplicationTransaction(adopter, USER_ID, "Personal circumstances"));

    const application = await getDoc(ref);
    assert.equal(application.data().status, "withdrawn");
    assert.equal(application.data().withdrawalReason, "Personal circumstances");
    assert.ok(application.data().withdrawnAt instanceof Timestamp);
  });

  test("allows reviewing and visit-completed applications to be withdrawn", async () => {
    await createValidApplication();
    await markApplicationReviewing(adminDb());
    await assertSucceeds(withdrawApplicationTransaction(userDb()));
    assert.equal((await getDoc(doc(userDb(), "applications", applicationId()))).data().status, "withdrawn");

    await testEnv.clearFirestore();
    await seedPet();
    await seedAdmin();
    await createValidApplication();
    await markApplicationReviewing(adminDb());
    await scheduleVisitBatch(adminDb());
    await completeVisitBatch(adminDb());
    await assertSucceeds(withdrawApplicationTransaction(userDb(), USER_ID, "Changed my mind"));
    assert.equal((await getDoc(doc(userDb(), "applications", applicationId()))).data().status, "withdrawn");
    assert.equal((await getDoc(doc(adminDb(), "appointments", appointmentId()))).data().status, "completed");
    await assertFails(getDoc(doc(userDb(), "appointments", appointmentId())));
    await assertSucceeds(getDoc(doc(adminDb(), "appointments", appointmentId())));
  });

  test("atomically withdraws a scheduled application, cancels its visit, and releases its slot", async () => {
    await createValidApplication();
    const admin = adminDb();
    await markApplicationReviewing(admin);
    await scheduleVisitBatch(admin);

    const adopter = userDb();
    await assertSucceeds(withdrawApplicationTransaction(adopter, USER_ID, "Adopted elsewhere"));

    assert.equal((await getDoc(doc(adopter, "applications", applicationId()))).data().status, "withdrawn");
    assert.equal((await getDoc(doc(adopter, "appointments", appointmentId()))).data().status, "cancelled");
    assert.equal((await getDoc(doc(admin, "visitSlots", visitSlotId()))).exists(), false);
  });

  test("rolls back withdrawal when the active appointment and slot are not cancelled", async () => {
    await createValidApplication();
    const admin = adminDb();
    await markApplicationReviewing(admin);
    await scheduleVisitBatch(admin);

    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), withdrawalFields()));

    assert.equal((await getDoc(doc(admin, "applications", applicationId()))).data().status, "visit scheduled");
    assert.equal((await getDoc(doc(admin, "appointments", appointmentId()))).data().status, "scheduled");
    assert.equal((await getDoc(doc(admin, "visitSlots", visitSlotId()))).exists(), true);
  });

  test("rejects withdrawal by a different adopter", async () => {
    await createValidApplication();
    await assertFails(updateDoc(
      doc(userDb(OTHER_USER_ID), "applications", applicationId()),
      withdrawalFields("Not my application")
    ));
  });

  test("rejects protected-field changes and fake withdrawal timestamps", async () => {
    await createValidApplication();
    const ref = doc(userDb(), "applications", applicationId());
    await assertFails(updateDoc(ref, {
      ...withdrawalFields(),
      petId: "another-pet"
    }));
    await assertFails(updateDoc(ref, {
      status: "withdrawn",
      withdrawnAt: Timestamp.fromDate(new Date("2000-01-01T00:00:00Z")),
      withdrawalReason: "Backdated",
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects repeated withdrawal and rejected-to-withdrawn transitions", async () => {
    await createValidApplication();
    const ref = doc(userDb(), "applications", applicationId());
    await assertSucceeds(updateDoc(ref, withdrawalFields()));
    await assertFails(updateDoc(ref, withdrawalFields("Second attempt")));

    await testEnv.clearFirestore();
    await seedPet();
    await seedAdmin();
    await createValidApplication();
    await assertSucceeds(updateDoc(
      doc(adminDb(), "applications", applicationId()),
      rejectionFields()
    ));
    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), withdrawalFields()));
  });

  test("blocks withdrawal after approval without orphaning the reserved pet", async () => {
    await seedPendingHandover();
    const adopter = userDb();

    await assertFails(withdrawApplicationTransaction(adopter, USER_ID, "Unable to continue"));

    const application = await getDoc(doc(adopter, "applications", applicationId()));
    const adoption = await getDoc(doc(adopter, "adoptions", applicationId()));
    const pet = await getDoc(doc(adopter, "pets", PET_ID));
    assert.equal(application.data().status, "approved");
    assert.equal(adoption.data().status, "pending_handover");
    assert.equal(pet.data().status, "reserved");
    assert.equal(pet.data().adoptionStatus, "reserved");
    assert.equal(pet.data().activeAdoptionId, applicationId());
  });

  test("blocks withdrawal after approval and completed adoption", async () => {
    await seedPendingHandover();
    const admin = adminDb();
    const batch = writeBatch(admin);
    batch.update(doc(admin, "adoptions", applicationId()), {
      status: "completed",
      handoverStatus: "completed",
      handoverCompletedAt: serverTimestamp(),
      completedAt: serverTimestamp(),
      completedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    batch.update(doc(admin, "pets", PET_ID), {
      status: "adopted",
      adoptionStatus: "adopted",
      adoptedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    await assertSucceeds(batch.commit());

    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), withdrawalFields()));
    assert.equal((await getDoc(doc(admin, "applications", applicationId()))).data().status, "approved");
    assert.equal((await getDoc(doc(admin, "adoptions", applicationId()))).data().status, "completed");
    assert.equal((await getDoc(doc(admin, "pets", PET_ID))).data().status, "adopted");
  });

  test("concurrent staff rejection and adopter withdrawal end in one valid terminal state", async () => {
    await createValidApplication();
    const admin = adminDb();
    await markApplicationReviewing(admin);
    await scheduleVisitBatch(admin);
    await completeVisitBatch(admin);

    const outcomes = await Promise.allSettled([
      updateDoc(doc(userDb(), "applications", applicationId()), withdrawalFields("No longer proceeding")),
      updateDoc(doc(adminDb(), "applications", applicationId()), rejectionFields())
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);
    assert.ok(["withdrawn", "rejected"].includes(
      (await getDoc(doc(admin, "applications", applicationId()))).data().status
    ));
  });
});

describe("atomic visit workflows", () => {
  beforeEach(async () => {
    await createValidApplication();
  });

  test("creates the appointment, schedule lock, and application transition together", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    const visit = await assertSucceeds(scheduleVisitBatch(db));

    const appointment = await getDoc(doc(db, "appointments", appointmentId()));
    const application = await getDoc(doc(db, "applications", applicationId()));
    const slot = await getDoc(doc(db, "visitSlots", visit.slotId));
    assert.equal(appointment.data().status, "scheduled");
    assert.equal(application.data().status, "visit scheduled");
    assert.equal(application.data().activeAppointmentId, appointmentId());
    assert.equal(slot.data().appointmentId, appointmentId());
  });

  test("does not leave an appointment or lock when the application is ineligible", async () => {
    const db = adminDb();
    await assertFails(scheduleVisitBatch(db));

    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).exists(), false);
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId()))).exists(), false);
    assert.equal((await getDoc(doc(db, "applications", applicationId()))).data().status, "pending");
  });

  test("rejects standalone appointment creation and standalone application scheduling", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    await assertFails(setDoc(doc(db, "appointments", appointmentId()), scheduledVisitData()));
    await assertFails(updateDoc(doc(db, "applications", applicationId()), {
      status: "visit scheduled",
      visitScheduledAt: Timestamp.fromDate(new Date(Date.now() + 3_600_000)),
      activeAppointmentId: appointmentId(),
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects an adopter creating an appointment and slot lock directly", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    const adopter = userDb();
    const data = scheduledVisitData({ scheduledAt: visitSlotTimestamp() });
    const batch = writeBatch(adopter);
    batch.set(doc(adopter, "appointments", appointmentId()), data);
    batch.set(doc(adopter, "visitSlots", data.slotId), {
      appointmentId: appointmentId(),
      applicationId: applicationId(),
      slotKey: data.slotKey,
      scheduledAt: data.scheduledAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    await assertFails(batch.commit());
  });

  test("uses deterministic appointment IDs to reject duplicate scheduling", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    await assertFails(scheduleVisitBatch(db));

    const snapshot = await getDocs(query(
      collection(db, "appointments"),
      where("applicationId", "==", applicationId())
    ));
    assert.equal(snapshot.size, 1);
  });

  test("allows only one application to claim a visit time slot", async () => {
    const db = adminDb();
    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));
    await markApplicationReviewing(db);
    await markApplicationReviewing(db, competingId);
    await scheduleVisitBatch(db);
    await assertFails(scheduleVisitBatch(db, { userId: OTHER_USER_ID }));

    assert.equal((await getDoc(doc(db, "applications", competingId))).data().status, "reviewing");
    assert.equal((await getDoc(doc(db, "appointments", appointmentId(OTHER_USER_ID)))).exists(), false);
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId()))).data().appointmentId, appointmentId());
  });

  test("allows exactly one of two concurrent transactions to reserve the same slot", async () => {
    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));
    await markApplicationReviewing(adminDb());
    await markApplicationReviewing(adminDb(), competingId);

    const outcomes = await Promise.allSettled([
      scheduleVisitTransaction(adminDb()),
      scheduleVisitTransaction(adminDb(), { userId: OTHER_USER_ID })
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);

    const appointments = await getDocs(collection(adminDb(), "appointments"));
    const slot = await getDoc(doc(adminDb(), "visitSlots", visitSlotId()));
    const applications = await Promise.all([
      getDoc(doc(adminDb(), "applications", applicationId())),
      getDoc(doc(adminDb(), "applications", competingId))
    ]);
    assert.equal(appointments.size, 1);
    assert.equal(slot.exists(), true);
    assert.equal(appointments.docs[0].id, slot.data().appointmentId);
    assert.deepEqual(applications.map((snapshot) => snapshot.data().status).sort(), ["reviewing", "visit scheduled"]);
  });

  test("allows two applications to reserve different slots", async () => {
    const db = adminDb();
    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));
    await markApplicationReviewing(db);
    await markApplicationReviewing(db, competingId);

    const outcomes = await Promise.allSettled([
      scheduleVisitTransaction(adminDb(), { slotId: visitSlotId("first") }),
      scheduleVisitTransaction(adminDb(), { userId: OTHER_USER_ID, slotId: visitSlotId("second") })
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 2);
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("first")))).exists(), true);
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("second")))).exists(), true);
  });

  test("rejects a noncanonical slot ID even when appointment and slot point to each other", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    const data = scheduledVisitData();
    data.slotId = `alternate-${data.slotId}`;
    const batch = writeBatch(db);
    batch.set(doc(db, "appointments", appointmentId()), data);
    batch.set(doc(db, "visitSlots", data.slotId), {
      appointmentId: appointmentId(),
      applicationId: applicationId(),
      slotKey: data.slotKey,
      scheduledAt: data.scheduledAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "applications", applicationId()), {
      status: "visit scheduled",
      visitScheduledAt: data.scheduledAt,
      activeAppointmentId: appointmentId(),
      updatedAt: serverTimestamp()
    });

    await assertFails(batch.commit());
    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).exists(), false);
    assert.equal((await getDoc(doc(db, "visitSlots", data.slotId))).exists(), false);
  });

  test("completes a visit and releases its slot atomically", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    await assertSucceeds(completeVisitBatch(db));

    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).data().status, "completed");
    assert.equal((await getDoc(doc(db, "applications", applicationId()))).data().status, "visit completed");
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId()))).exists(), false);
  });

  test("rejects partial visit completion and preserves the scheduled state", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    await assertFails(updateDoc(doc(db, "appointments", appointmentId()), {
      status: "completed",
      updatedAt: serverTimestamp()
    }));

    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).data().status, "scheduled");
    assert.equal((await getDoc(doc(db, "applications", applicationId()))).data().status, "visit scheduled");
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId()))).exists(), true);
  });

  test("approves a cancellation request with appointment, application, and slot changes together", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    await updateDoc(doc(userDb(), "appointments", appointmentId()), {
      status: "cancel requested",
      requestType: "cancel",
      requestStatus: "pending",
      requestNote: "Unable to attend.",
      requestedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    const batch = writeBatch(db);
    batch.update(doc(db, "appointments", appointmentId()), {
      status: "cancelled",
      requestStatus: "approved",
      requestResolvedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "applications", applicationId()), {
      status: "reviewing",
      visitCompletedAt: null,
      activeAppointmentId: appointmentId(),
      updatedAt: serverTimestamp()
    });
    batch.delete(doc(db, "visitSlots", visitSlotId()));
    await assertSucceeds(batch.commit());

    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).data().status, "cancelled");
    assert.equal((await getDoc(doc(db, "applications", applicationId()))).data().status, "reviewing");
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId()))).exists(), false);

    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));
    await markApplicationReviewing(db, competingId);
    await assertSucceeds(scheduleVisitBatch(db, { userId: OTHER_USER_ID }));
    assert.equal(
      (await getDoc(doc(db, "visitSlots", visitSlotId()))).data().appointmentId,
      appointmentId(OTHER_USER_ID)
    );
  });

  test("reschedules the appointment, application date, and slot lock atomically", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    await updateDoc(doc(userDb(), "appointments", appointmentId()), {
      status: "reschedule requested",
      requestType: "reschedule",
      requestStatus: "pending",
      requestNote: "Please move the visit.",
      requestedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    const newSlotId = visitSlotId("rescheduled");
    const newScheduledAt = visitSlotTimestamp("rescheduled");
    const newSlotKey = visitSlotKey("rescheduled");
    const batch = writeBatch(db);
    batch.update(doc(db, "appointments", appointmentId()), {
      status: "scheduled",
      requestStatus: "approved",
      requestResolvedAt: serverTimestamp(),
      scheduledAt: newScheduledAt,
      scheduleText: "Rescheduled future visit",
      slotId: newSlotId,
      slotKey: newSlotKey,
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "applications", applicationId()), {
      visitScheduledAt: newScheduledAt,
      activeAppointmentId: appointmentId(),
      updatedAt: serverTimestamp()
    });
    batch.delete(doc(db, "visitSlots", visitSlotId()));
    batch.set(doc(db, "visitSlots", newSlotId), {
      appointmentId: appointmentId(),
      applicationId: applicationId(),
      slotKey: newSlotKey,
      scheduledAt: newScheduledAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    await assertSucceeds(batch.commit());

    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId()))).exists(), false);
    assert.equal((await getDoc(doc(db, "visitSlots", newSlotId))).data().appointmentId, appointmentId());
    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).data().slotId, newSlotId);
    assert.equal(
      (await getDoc(doc(db, "applications", applicationId()))).data().visitScheduledAt.toMillis(),
      newScheduledAt.toMillis()
    );
  });

  test("keeps the original reservation when a reschedule target is already occupied", async () => {
    const db = adminDb();
    const competingId = applicationId(OTHER_USER_ID);
    await setDoc(doc(userDb(OTHER_USER_ID), "applications", competingId), validApplication({
      userId: OTHER_USER_ID,
      applicantId: OTHER_USER_ID
    }));
    await markApplicationReviewing(db);
    await markApplicationReviewing(db, competingId);
    await scheduleVisitBatch(db, { slotId: visitSlotId("first") });
    await scheduleVisitBatch(db, { userId: OTHER_USER_ID, slotId: visitSlotId("second") });
    await updateDoc(doc(userDb(), "appointments", appointmentId()), {
      status: "reschedule requested",
      requestType: "reschedule",
      requestStatus: "pending",
      requestNote: "Please move the visit.",
      requestedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    await assert.rejects(rescheduleVisitTransaction(adminDb(), { newSlotId: visitSlotId("second") }));

    const appointment = await getDoc(doc(db, "appointments", appointmentId()));
    assert.equal(appointment.data().status, "reschedule requested");
    assert.equal(appointment.data().slotId, visitSlotId("first"));
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId("first")))).data().appointmentId, appointmentId());
    assert.equal(
      (await getDoc(doc(db, "visitSlots", visitSlotId("second")))).data().appointmentId,
      appointmentId(OTHER_USER_ID)
    );
  });

  test("rejecting a scheduled application cancels its visit and releases the slot", async () => {
    const db = adminDb();
    await markApplicationReviewing(db);
    await scheduleVisitBatch(db);
    const batch = writeBatch(db);
    batch.update(doc(db, "applications", applicationId()), {
      ...rejectionFields(),
      activeAppointmentId: appointmentId(),
    });
    batch.update(doc(db, "appointments", appointmentId()), {
      status: "cancelled",
      updatedAt: serverTimestamp()
    });
    batch.delete(doc(db, "visitSlots", visitSlotId()));
    await assertSucceeds(batch.commit());

    const application = await getDoc(doc(db, "applications", applicationId()));
    assert.equal(application.data().status, "rejected");
    assert.equal(application.data().rejectedBy, ADMIN_ID);
    assert.equal(application.data().rejectionReason, "Current housing setup is not suitable for this pet.");
    assert.ok(application.data().rejectedAt instanceof Timestamp);
    assert.equal((await getDoc(doc(db, "appointments", appointmentId()))).data().status, "cancelled");
    assert.equal((await getDoc(doc(db, "visitSlots", visitSlotId()))).exists(), false);
  });
});

describe("adoption lifecycle", () => {
  test("[handover] allows an admin to propose a future handover without completing adoption", async () => {
    await seedPendingHandover({ handoverDate: null });
    const proposedAt = Timestamp.fromDate(new Date(Date.now() + 3_600_000));
    await assertSucceeds(updateDoc(doc(adminDb(), "adoptions", applicationId()), {
      handoverDate: proposedAt,
      handoverStatus: "proposed",
      handoverProposedAt: serverTimestamp(),
      handoverProposedBy: ADMIN_ID,
      handoverScheduledAt: proposedAt,
      handoverConfirmedAt: null,
      handoverLocation: "HALAS Shelter",
      handoverInstructions: "Bring one valid ID.",
      updatedAt: serverTimestamp()
    }));
    const adoption = (await getDoc(doc(adminDb(), "adoptions", applicationId()))).data();
    assert.equal(adoption.status, "pending_handover");
    assert.equal(adoption.handoverStatus, "proposed");
  });

  test("[handover] a stale admin cannot overwrite a newer proposal", async () => {
    const originalSchedule = Timestamp.fromDate(new Date(Date.now() + 3_600_000));
    await seedPendingHandover({ handoverDate: originalSchedule, handoverStatus: "proposed" });
    const replacementSchedule = Timestamp.fromDate(new Date(Date.now() + 7_200_000));
    const ref = doc(adminDb(), "adoptions", applicationId());

    await assertFails(updateDoc(ref, {
      handoverDate: replacementSchedule,
      handoverStatus: "proposed",
      handoverProposedAt: serverTimestamp(),
      handoverProposedBy: ADMIN_ID,
      handoverScheduledAt: replacementSchedule,
      handoverConfirmedAt: null,
      handoverLocation: "HALAS Shelter",
      handoverInstructions: "Bring one valid ID.",
      updatedAt: serverTimestamp()
    }));

    const adoption = (await getDoc(ref)).data();
    assert.equal(adoption.handoverStatus, "proposed");
    assert.equal(adoption.handoverScheduledAt.toMillis(), originalSchedule.toMillis());
  });

  test("[handover] adopter can confirm only their own proposed handover", async () => {
    const scheduledAt = Timestamp.fromDate(new Date(Date.now() + 3_600_000));
    await seedPendingHandover({ handoverDate: scheduledAt, handoverStatus: "proposed" });
    await assertFails(updateDoc(doc(userDb(OTHER_USER_ID), "adoptions", applicationId()), {
      handoverStatus: "scheduled",
      handoverConfirmedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
    await assertSucceeds(updateDoc(doc(userDb(), "adoptions", applicationId()), {
      handoverStatus: "scheduled",
      handoverConfirmedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
    const adoption = (await getDoc(doc(userDb(), "adoptions", applicationId()))).data();
    assert.equal(adoption.handoverStatus, "scheduled");
    assert.equal(adoption.status, "pending_handover");
    assert.equal((await getDoc(doc(userDb(), "applications", applicationId()))).data().status, "approved");
    assert.equal((await getDoc(doc(userDb(), "pets", PET_ID))).data().status, "reserved");
  });

  test("[handover] validates replacement availability and permits an owned reschedule request", async () => {
    const scheduledAt = Timestamp.fromDate(new Date(Date.now() + 3_600_000));
    await seedPendingHandover({ handoverDate: scheduledAt, handoverStatus: "proposed" });
    const ref = doc(userDb(), "adoptions", applicationId());
    await assertFails(updateDoc(ref, {
      handoverStatus: "reschedule_requested",
      handoverRescheduleRequestedAt: serverTimestamp(),
      handoverRescheduleNotes: "",
      handoverReplacementAvailability: [],
      updatedAt: serverTimestamp()
    }));
    const invalidRange = handoverReplacementOptions(-1);
    await assertFails(updateDoc(ref, {
      handoverStatus: "reschedule_requested",
      handoverRescheduleRequestedAt: serverTimestamp(),
      handoverRescheduleNotes: "",
      handoverReplacementAvailability: invalidRange,
      updatedAt: serverTimestamp()
    }));
    await assertSucceeds(updateDoc(ref, {
      handoverStatus: "reschedule_requested",
      handoverRescheduleRequestedAt: serverTimestamp(),
      handoverRescheduleNotes: "Available the following afternoon.",
      handoverReplacementAvailability: handoverReplacementOptions(),
      updatedAt: serverTimestamp()
    }));
    const adoption = (await getDoc(ref)).data();
    assert.equal(adoption.handoverStatus, "reschedule_requested");
    assert.equal(adoption.status, "pending_handover");
  });

  test("[handover] admin can replace a requested proposal and the old proposal cannot be confirmed", async () => {
    const oldSchedule = Timestamp.fromDate(new Date(Date.now() + 3_600_000));
    await seedPendingHandover({ handoverDate: oldSchedule, handoverStatus: "proposed" });
    await updateDoc(doc(userDb(), "adoptions", applicationId()), {
      handoverStatus: "reschedule_requested",
      handoverRescheduleRequestedAt: serverTimestamp(),
      handoverRescheduleNotes: "Please use my replacement range.",
      handoverReplacementAvailability: handoverReplacementOptions(),
      updatedAt: serverTimestamp()
    });
    await assertFails(updateDoc(doc(userDb(), "adoptions", applicationId()), {
      handoverStatus: "scheduled",
      handoverConfirmedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
    const replacementSchedule = Timestamp.fromDate(new Date(Date.now() + 26 * 3_600_000));
    await assertSucceeds(updateDoc(doc(adminDb(), "adoptions", applicationId()), {
      handoverDate: replacementSchedule,
      handoverStatus: "proposed",
      handoverProposedAt: serverTimestamp(),
      handoverProposedBy: ADMIN_ID,
      handoverScheduledAt: replacementSchedule,
      handoverConfirmedAt: null,
      handoverLocation: "HALAS Shelter",
      handoverInstructions: "Bring one valid ID.",
      updatedAt: serverTimestamp()
    }));
    const adoption = (await getDoc(doc(adminDb(), "adoptions", applicationId()))).data();
    assert.equal(adoption.handoverStatus, "proposed");
    assert.equal(adoption.handoverScheduledAt.toMillis(), replacementSchedule.toMillis());
  });

  test("completes an adoption and marks the pet adopted atomically", async () => {
    await seedPendingHandover();
    const db = adminDb();
    await assertSucceeds(completeHandoverBatch(db).commit());

    const application = await getDoc(doc(db, "applications", applicationId()));
    const pet = await getDoc(doc(db, "pets", PET_ID));
    const adoption = await getDoc(doc(db, "adoptions", applicationId()));
    assert.equal(application.data().status, "approved");
    assert.equal(pet.data().status, "adopted");
    assert.equal(adoption.data().status, "completed");
    assert.equal(adoption.data().handoverStatus, "completed");
    assert.equal(adoption.data().applicationId, applicationId());
    assert.equal(adoption.data().petId, PET_ID);
    assert.equal(adoption.data().adopterId, USER_ID);
    assert.ok(adoption.data().approvalDate instanceof Timestamp);
    assert.ok(adoption.data().handoverScheduledAt instanceof Timestamp);
    assert.ok(adoption.data().handoverConfirmedAt instanceof Timestamp);
    assert.ok(adoption.data().handoverCompletedAt instanceof Timestamp);
    assert.ok(adoption.data().completedAt instanceof Timestamp);
    assert.equal(adoption.data().completedBy, ADMIN_ID);
    await assertSucceeds(getDoc(doc(userDb(), "adoptions", applicationId())));
    await assertFails(updateDoc(doc(db, "adoptions", applicationId()), {
      handoverLocation: "A rewritten location",
      updatedAt: serverTimestamp()
    }));
  });

  test("[handover] rejects every partial completion write", async () => {
    await seedPendingHandover();
    const db = adminDb();

    await assertFails(completeHandoverBatch(db, { updatePet: false }).commit());
    await assertFails(completeHandoverBatch(db, { updateAdoption: false }).commit());

    const application = await getDoc(doc(db, "applications", applicationId()));
    const adoption = await getDoc(doc(db, "adoptions", applicationId()));
    const pet = await getDoc(doc(db, "pets", PET_ID));
    assert.equal(application.data().status, "approved");
    assert.equal(adoption.data().status, "pending_handover");
    assert.equal(adoption.data().handoverStatus, "scheduled");
    assert.equal(pet.data().status, "reserved");
    assert.equal(pet.data().activeAdoptionId, applicationId());
  });

  test("[handover] rolls back completion when the adopter relationship is inconsistent", async () => {
    await seedPendingHandover();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "applications", applicationId()), {
        userId: OTHER_USER_ID,
        applicantId: OTHER_USER_ID
      });
    });

    const db = adminDb();
    await assertFails(completeHandoverBatch(db).commit());

    const adoption = await getDoc(doc(db, "adoptions", applicationId()));
    const pet = await getDoc(doc(db, "pets", PET_ID));
    assert.equal(adoption.data().status, "pending_handover");
    assert.equal(adoption.data().completedAt, null);
    assert.equal(pet.data().status, "reserved");
    assert.equal(pet.data().activeAdoptionId, applicationId());
  });

  test("[handover] rejects duplicate completion without changing its audit fields", async () => {
    await seedPendingHandover();
    const db = adminDb();
    await assertSucceeds(completeHandoverBatch(db).commit());
    const completed = (await getDoc(doc(db, "adoptions", applicationId()))).data();

    await assertFails(completeHandoverBatch(db).commit());

    const duplicate = (await getDoc(doc(db, "adoptions", applicationId()))).data();
    assert.equal(duplicate.status, "completed");
    assert.equal(duplicate.completedAt.toMillis(), completed.completedAt.toMillis());
    assert.equal(duplicate.completedBy, ADMIN_ID);
  });

  test("[handover] rejects a scheduled label without adopter confirmation", async () => {
    await seedPendingHandover();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "adoptions", applicationId()), {
        handoverConfirmedAt: null
      });
    });

    const db = adminDb();
    await assertFails(completeHandoverBatch(db).commit());
    assert.equal((await getDoc(doc(db, "adoptions", applicationId()))).data().status, "pending_handover");
    assert.equal((await getDoc(doc(db, "pets", PET_ID))).data().status, "reserved");
  });

  test("[handover] rejects completion without a confirmed scheduled handover", async () => {
    await seedPendingHandover({ handoverDate: null, handoverStatus: "not_scheduled" });
    const db = adminDb();
    const batch = writeBatch(db);
    batch.update(doc(db, "adoptions", applicationId()), {
      status: "completed",
      handoverStatus: "completed",
      handoverCompletedAt: serverTimestamp(),
      completedAt: serverTimestamp(),
      completedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "pets", PET_ID), {
      status: "adopted",
      adoptionStatus: "adopted",
      adoptedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    await assertFails(batch.commit());
  });

  test("[handover] rejects completion before the confirmed handover time", async () => {
    await seedPendingHandover({ handoverDate: Timestamp.fromDate(new Date(Date.now() + 3_600_000)), handoverStatus: "scheduled" });
    const db = adminDb();
    const batch = writeBatch(db);
    batch.update(doc(db, "adoptions", applicationId()), {
      status: "completed",
      handoverStatus: "completed",
      handoverCompletedAt: serverTimestamp(),
      completedAt: serverTimestamp(),
      completedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "pets", PET_ID), {
      status: "adopted",
      adoptionStatus: "adopted",
      adoptedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    await assertFails(batch.commit());
  });

  test("cancels a pending adoption and returns the pet to available atomically", async () => {
    await seedPendingHandover();
    const db = adminDb();
    const cancellationReason = "The adopter can no longer complete the handover.";
    await assertSucceeds(cancelPendingAdoptionBatch(db, { cancellationReason }).commit());

    const pet = await getDoc(doc(db, "pets", PET_ID));
    const adoption = await getDoc(doc(db, "adoptions", applicationId()));
    assert.equal(pet.data().status, "available");
    assert.equal(pet.data().adoptionStatus, "available");
    assert.equal(pet.data().activeAdoptionId, null);
    assert.equal(adoption.data().status, "cancelled");
    assert.equal(adoption.data().cancellationReason, cancellationReason);
    assert.ok(adoption.data().cancelledAt instanceof Timestamp);
    assert.equal(adoption.data().cancelledBy, ADMIN_ID);
  });

  test("rejects every partial post-approval cancellation and leaves no orphaned state", async () => {
    await seedPendingHandover();
    const db = adminDb();

    await assertFails(cancelPendingAdoptionBatch(db, { updatePet: false }).commit());
    await assertFails(cancelPendingAdoptionBatch(db, { updateApplication: false }).commit());
    await assertFails(cancelPendingAdoptionBatch(db, { updateAdoption: false }).commit());

    const application = await getDoc(doc(db, "applications", applicationId()));
    const adoption = await getDoc(doc(db, "adoptions", applicationId()));
    const pet = await getDoc(doc(db, "pets", PET_ID));
    assert.equal(application.data().status, "approved");
    assert.equal(adoption.data().status, "pending_handover");
    assert.equal(pet.data().status, "reserved");
    assert.equal(pet.data().activeAdoptionId, applicationId());
  });

  test("does not release a pet reserved for a different active adoption", async () => {
    await seedPendingHandover();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await updateDoc(doc(db, "pets", PET_ID), {
        activeAdoptionId: "other-active-adoption"
      });
      await setDoc(doc(db, "adoptions", "other-active-adoption"), {
        applicationId: "other-application",
        petId: PET_ID,
        adopterId: OTHER_USER_ID,
        status: "pending_handover"
      });
    });

    const db = adminDb();
    await assertFails(cancelPendingAdoptionBatch(db).commit());

    const application = await getDoc(doc(db, "applications", applicationId()));
    const adoption = await getDoc(doc(db, "adoptions", applicationId()));
    const pet = await getDoc(doc(db, "pets", PET_ID));
    assert.equal(application.data().status, "approved");
    assert.equal(adoption.data().status, "pending_handover");
    assert.equal(pet.data().status, "reserved");
    assert.equal(pet.data().activeAdoptionId, "other-active-adoption");
  });

  test("rolls back cancellation when the approved adopter relationship is inconsistent", async () => {
    await seedPendingHandover();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "applications", applicationId()), {
        userId: OTHER_USER_ID,
        applicantId: OTHER_USER_ID
      });
    });

    const db = adminDb();
    await assertFails(cancelPendingAdoptionBatch(db).commit());
    assert.equal((await getDoc(doc(db, "adoptions", applicationId()))).data().status, "pending_handover");
    assert.equal((await getDoc(doc(db, "pets", PET_ID))).data().status, "reserved");
  });

  test("rejects cancellation with an empty, whitespace-only, or oversized reason", async () => {
    await seedPendingHandover();
    const db = adminDb();

    for (const cancellationReason of ["", "   ", "x".repeat(501)]) {
      const batch = writeBatch(db);
      batch.update(doc(db, "adoptions", applicationId()), {
        status: "cancelled",
        cancelledAt: serverTimestamp(),
        cancelledBy: ADMIN_ID,
        cancellationReason,
        updatedAt: serverTimestamp()
      });
      batch.update(doc(db, "applications", applicationId()), {
        status: "cancelled",
        closedReason: "Approved adoption cancelled before handover.",
        updatedAt: serverTimestamp()
      });
      batch.update(doc(db, "pets", PET_ID), {
        status: "available",
        adoptionStatus: "available",
        activeAdoptionId: null,
        reservedAt: null,
        updatedAt: serverTimestamp()
      });
      await assertFails(batch.commit());
    }

    assert.equal((await getDoc(doc(db, "adoptions", applicationId()))).data().status, "pending_handover");
    assert.equal((await getDoc(doc(db, "pets", PET_ID))).data().status, "reserved");
  });

  test("rejects completion after cancellation without changing the available pet", async () => {
    await seedPendingHandover();
    const db = adminDb();
    const cancellation = writeBatch(db);
    cancellation.update(doc(db, "adoptions", applicationId()), {
      status: "cancelled",
      cancelledAt: serverTimestamp(),
      cancelledBy: ADMIN_ID,
      cancellationReason: "The adopter can no longer complete the handover.",
      updatedAt: serverTimestamp()
    });
    cancellation.update(doc(db, "applications", applicationId()), {
      status: "cancelled",
      closedReason: "Approved adoption cancelled before handover.",
      updatedAt: serverTimestamp()
    });
    cancellation.update(doc(db, "pets", PET_ID), {
      status: "available",
      adoptionStatus: "available",
      activeAdoptionId: null,
      reservedAt: null,
      updatedAt: serverTimestamp()
    });
    await cancellation.commit();

    const completion = writeBatch(db);
    completion.update(doc(db, "adoptions", applicationId()), {
      status: "completed",
      completedAt: serverTimestamp(),
      completedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    completion.update(doc(db, "pets", PET_ID), {
      status: "adopted",
      adoptionStatus: "adopted",
      adoptedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    await assertFails(completion.commit());

    assert.equal((await getDoc(doc(db, "adoptions", applicationId()))).data().status, "cancelled");
    assert.equal((await getDoc(doc(db, "pets", PET_ID))).data().status, "available");
  });

  for (const status of ["reserved", "adopted"]) {
    test(`rejects an ordinary user setting a pet to ${status}`, async () => {
      await assertFails(updateDoc(doc(userDb(), "pets", PET_ID), {
        status,
        adoptionStatus: status
      }));
    });
  }

  test("rejects an ordinary user creating a fake completed adoption", async () => {
    const now = Timestamp.now();
    await assertFails(setDoc(doc(userDb(), "adoptions", applicationId()), {
      applicationId: applicationId(),
      petId: PET_ID,
      adopterId: USER_ID,
      approvalDate: now,
      handoverDate: now,
      status: "completed",
      completedAt: now,
      completedBy: USER_ID,
      cancelledAt: null,
      cancelledBy: null,
      updatedAt: now
    }));
  });

  test("rejects an ordinary user completing an adoption or changing completion audit fields", async () => {
    await seedPendingHandover();
    const ref = doc(userDb(), "adoptions", applicationId());
    await assertFails(updateDoc(ref, {
      status: "completed",
      completedAt: serverTimestamp(),
      completedBy: USER_ID,
      updatedAt: serverTimestamp()
    }));
    await assertFails(updateDoc(ref, {
      completedAt: serverTimestamp(),
      completedBy: USER_ID,
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects a user cancelling another adopter's pending adoption", async () => {
    await seedPendingHandover();
    await assertFails(updateDoc(doc(userDb(OTHER_USER_ID), "adoptions", applicationId()), {
      status: "cancelled",
      cancelledAt: serverTimestamp(),
      cancelledBy: OTHER_USER_ID,
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects changing the approved adopter identity", async () => {
    await seedPendingHandover({ handoverDate: null });
    await assertFails(updateDoc(doc(adminDb(), "adoptions", applicationId()), {
      adopterId: OTHER_USER_ID,
      handoverDate: Timestamp.fromDate(new Date(Date.now() + 3_600_000)),
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects completion unless the pet is marked adopted in the same batch", async () => {
    await seedPendingHandover();
    await assertFails(updateDoc(doc(adminDb(), "adoptions", applicationId()), {
      status: "completed",
      completedAt: serverTimestamp(),
      completedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    }));
  });

  test("rejects direct admin changes from available to reserved or adopted", async () => {
    const db = adminDb();
    await assertFails(updateDoc(doc(db, "pets", PET_ID), {
      status: "reserved",
      adoptionStatus: "reserved",
      activeAdoptionId: applicationId()
    }));
    await assertFails(updateDoc(doc(db, "pets", PET_ID), {
      status: "adopted",
      adoptionStatus: "adopted"
    }));
  });
});

function currentHomeVisitOptions() {
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  return [
    { date, availableFrom: "09:00", availableUntil: "12:00" },
    { date, availableFrom: "13:00", availableUntil: "17:00" }
  ];
}

function replacementHomeVisitOptions() {
  return [currentHomeVisitOptions()[0]];
}

function availabilitySubmissionFields(options = currentHomeVisitOptions()) {
  return {
    homeVisitAvailabilityStatus: "submitted",
    homeVisitAvailabilityOptions: options,
    homeVisitSchedulingNotes: "Call on arrival.",
    homeVisitAddressConfirmed: true,
    confirmedHomeVisitAddress: "123 Sanctuary Road, Ulaanbaatar",
    confirmedContactNumber: "+976 9911 2233",
    homeVisitAddressConfirmedAt: serverTimestamp(),
    homeVisitAvailabilitySubmittedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

async function requestCanonicalAvailability() {
  await createValidApplication();
  const admin = adminDb();
  await markApplicationReviewing(admin);
  await updateDoc(doc(admin, "applications", applicationId()), {
    homeVisitAvailabilityStatus: "requested",
    homeVisitAvailabilityRequestedAt: serverTimestamp(),
    homeVisitAvailabilityRequestedBy: ADMIN_ID,
    updatedAt: serverTimestamp()
  });
}

async function submitCanonicalAvailability() {
  const db = userDb();
  const applicationRef = doc(db, "applications", applicationId());
  return runTransaction(db, async (transaction) => {
    const application = await transaction.get(applicationRef);
    const activeAppointmentId = application.data().activeAppointmentId || null;
    if (activeAppointmentId) {
      await transaction.get(doc(db, "appointments", activeAppointmentId));
    }
    transaction.update(applicationRef, availabilitySubmissionFields());
  });
}

function canonicalProposalData(options = currentHomeVisitOptions()) {
  const scheduledAt = visitSlotTimestamp();
  return {
    applicationId: applicationId(),
    userId: USER_ID,
    applicantId: USER_ID,
    applicantName: "Alex Adopter",
    adopterName: "Alex Adopter",
    email: "alex@example.test",
    contactNumber: "+976 9911 2233",
    contactNumberSnapshot: "+976 9911 2233",
    petId: PET_ID,
    petName: "Milo",
    type: "home_visit",
    scheduledAt,
    scheduleText: "Tomorrow at 10:00 AM",
    location: "123 Sanctuary Road, Ulaanbaatar",
    homeVisitAddressSnapshot: "123 Sanctuary Road, Ulaanbaatar",
    availabilityOptions: options,
    schedulingNotes: "Call on arrival.",
    note: "HALAS staff will conduct the evaluation.",
    status: "proposed",
    proposedAt: serverTimestamp(),
    proposedBy: ADMIN_ID,
    confirmedAt: null,
    createdBy: ADMIN_ID,
    slotId: visitSlotId(),
    slotKey: visitSlotKey(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

function evaluationFields(result = "suitable") {
  return {
    status: "completed",
    evaluationMessage: result === "follow_up"
      ? "Your Home Visit is complete. HALAS will contact you about the next step."
      : "Your Home Visit is complete. HALAS will now make the final application decision.",
    completedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

function internalEvaluationFields(result = "suitable", evaluatedBy = ADMIN_ID) {
  return {
    applicationId: applicationId(),
    appointmentId: appointmentId(),
    addressVerified: true,
    residenceTypeConfirmed: "House",
    householdAgreement: "yes",
    petAllowed: "yes",
    environmentSafe: true,
    spaceAppropriate: "suitable",
    existingPetsConsidered: "no_issue",
    potentialSafetyHazards: "None",
    staffObservations: "The environment was inspected by shelter staff.",
    evaluationNotes: result === "follow_up" ? "Landlord permission is still required." : "Suitable for the selected pet.",
    evaluationResult: result,
    evaluatedBy,
    evaluatedAt: serverTimestamp(),
    evaluationHistory: []
  };
}

async function prepareCanonicalProposal() {
  await requestCanonicalAvailability();
  const admin = adminDb();
  const options = currentHomeVisitOptions();
  await updateDoc(doc(userDb(), "applications", applicationId()), availabilitySubmissionFields(options));
  const proposal = canonicalProposalData(options);
  const batch = writeBatch(admin);
  batch.set(doc(admin, "appointments", appointmentId()), proposal);
  batch.set(doc(admin, "visitSlots", proposal.slotId), {
    appointmentId: appointmentId(),
    applicationId: applicationId(),
    slotKey: proposal.slotKey,
    scheduledAt: proposal.scheduledAt,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  batch.update(doc(admin, "applications", applicationId()), {
    status: "reviewing",
    visitScheduledAt: null,
    activeAppointmentId: appointmentId(),
    updatedAt: serverTimestamp()
  });
  await batch.commit();
  return proposal;
}

async function confirmCanonicalProposal() {
  const proposal = await prepareCanonicalProposal();
  const adopter = userDb();
  await runTransaction(adopter, async (transaction) => {
    const appointmentRef = doc(adopter, "appointments", appointmentId());
    const applicationRef = doc(adopter, "applications", applicationId());
    await transaction.get(appointmentRef);
    await transaction.get(applicationRef);
    transaction.update(appointmentRef, {
      status: "scheduled",
      confirmedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    transaction.update(applicationRef, {
      status: "home_visit_scheduled",
      visitScheduledAt: proposal.scheduledAt,
      activeAppointmentId: appointmentId(),
      updatedAt: serverTimestamp()
    });
  });
  return proposal;
}

async function makeCanonicalScheduleDue() {
  const past = Timestamp.fromMillis(Math.floor((Date.now() - 60_000) / 60_000) * 60_000);
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const bypass = context.firestore();
    await updateDoc(doc(bypass, "appointments", appointmentId()), { scheduledAt: past });
    await updateDoc(doc(bypass, "visitSlots", visitSlotId()), { scheduledAt: past });
  });
}

async function completeCanonicalEvaluation(result = "suitable") {
  await confirmCanonicalProposal();
  await makeCanonicalScheduleDue();
  const admin = adminDb();
  const batch = writeBatch(admin);
  batch.update(doc(admin, "appointments", appointmentId()), evaluationFields(result));
  batch.set(doc(admin, "homeEvaluations", appointmentId()), internalEvaluationFields(result));
  batch.update(doc(admin, "applications", applicationId()), {
    status: result === "suitable" ? "home_visit_completed" : "reviewing",
    visitCompletedAt: result === "suitable" ? serverTimestamp() : null,
    activeAppointmentId: appointmentId(),
    updatedAt: serverTimestamp()
  });
  batch.delete(doc(admin, "visitSlots", visitSlotId()));
  await batch.commit();
}

async function seedOwnedLegacyInternalAppointment(suffix = "legacy") {
  const legacyApplicationId = `${USER_ID}_${suffix}`;
  const legacyAppointmentId = `${legacyApplicationId}_visit`;
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "applications", legacyApplicationId), {
      userId: USER_ID,
      applicantId: USER_ID,
      petId: `${suffix}-pet`,
      status: "home_visit_completed",
      activeAppointmentId: legacyAppointmentId
    });
    await setDoc(doc(db, "appointments", legacyAppointmentId), {
      applicationId: legacyApplicationId,
      userId: USER_ID,
      applicantId: USER_ID,
      petId: `${suffix}-pet`,
      status: "completed",
      staffObservations: "Legacy staff-only assessment detail."
    });
  });
  return { legacyApplicationId, legacyAppointmentId };
}

async function readAppointmentsFromOwnedApplications(db, userId, maxApplications = null) {
  const constraints = [where("userId", "==", userId)];
  if (maxApplications) constraints.push(limit(maxApplications));
  const applicationSnapshot = await getDocs(query(
    collection(db, "applications"),
    ...constraints
  ));
  const appointmentIds = [...new Set(applicationSnapshot.docs
    .map((applicationDoc) => applicationDoc.data().activeAppointmentId)
    .filter((appointmentIdValue) => typeof appointmentIdValue === "string" && appointmentIdValue))];
  const appointmentReads = await Promise.all(appointmentIds.map(async (appointmentIdValue) => {
    try {
      const snapshot = await getDoc(doc(db, "appointments", appointmentIdValue));
      return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
    } catch {
      return null;
    }
  }));
  return appointmentReads.filter(Boolean);
}

function homeVisitChangeRequestBatch(db, type = "reschedule") {
  const batch = writeBatch(db);
  batch.update(doc(db, "appointments", appointmentId()), {
    status: `${type}_requested`,
    requestType: type,
    requestStatus: "pending",
    requestNote: type === "reschedule" ? "Please propose another schedule." : "Please cancel this Home Visit.",
    ...(type === "reschedule" ? { replacementAvailabilityOptions: replacementHomeVisitOptions() } : {}),
    requestedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  batch.update(doc(db, "applications", applicationId()), {
    status: "reviewing",
    visitScheduledAt: null,
    activeAppointmentId: appointmentId(),
    updatedAt: serverTimestamp()
  });
  batch.delete(doc(db, "visitSlots", visitSlotId()));
  return batch;
}

async function homeVisitChangeRequestTransaction(db, type = "reschedule", note = null) {
  const appointmentRef = doc(db, "appointments", appointmentId());
  return runTransaction(db, async (transaction) => {
    const appointment = await transaction.get(appointmentRef);
    const applicationRef = doc(db, "applications", appointment.data().applicationId);
    await transaction.get(applicationRef);
    transaction.update(appointmentRef, {
      status: `${type}_requested`,
      requestType: type,
      requestStatus: "pending",
      requestNote: note ?? (type === "reschedule" ? "Please propose another schedule." : "Please cancel this Home Visit."),
      ...(type === "reschedule" ? { replacementAvailabilityOptions: replacementHomeVisitOptions() } : {}),
      requestedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    transaction.update(applicationRef, {
      status: "reviewing",
      visitScheduledAt: null,
      activeAppointmentId: appointmentId(),
      updatedAt: serverTimestamp()
    });
    transaction.delete(doc(db, "visitSlots", visitSlotId()));
  });
}

function unableToCompleteBatch(db) {
  const batch = writeBatch(db);
  batch.update(doc(db, "appointments", appointmentId()), {
    status: "unable_to_complete",
    unableToCompleteAt: serverTimestamp(),
    unableToCompleteBy: ADMIN_ID,
    unableToCompleteReason: "The applicant was unavailable at the confirmed time.",
    updatedAt: serverTimestamp()
  });
  batch.update(doc(db, "applications", applicationId()), {
    status: "reviewing",
    visitScheduledAt: null,
    visitCompletedAt: null,
    activeAppointmentId: appointmentId(),
    updatedAt: serverTimestamp()
  });
  batch.delete(doc(db, "visitSlots", visitSlotId()));
  return batch;
}

describe("pre-defense access and Home Visit guards", () => {
  test("a stale admin cannot replace a newer Home Visit proposal", async () => {
    const original = await prepareCanonicalProposal();
    const replacementScheduledAt = visitSlotTimestamp("later");
    const replacementSlotId = visitSlotId("later");
    const replacementSlotKey = visitSlotKey("later");
    const admin = adminDb();
    const batch = writeBatch(admin);
    batch.update(doc(admin, "appointments", appointmentId()), {
      status: "proposed",
      scheduledAt: replacementScheduledAt,
      scheduleText: "Stale replacement proposal",
      slotId: replacementSlotId,
      slotKey: replacementSlotKey,
      proposedAt: serverTimestamp(),
      proposedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    batch.set(doc(admin, "visitSlots", replacementSlotId), {
      appointmentId: appointmentId(),
      applicationId: applicationId(),
      slotKey: replacementSlotKey,
      scheduledAt: replacementScheduledAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.update(doc(admin, "applications", applicationId()), {
      status: "reviewing",
      visitScheduledAt: null,
      activeAppointmentId: appointmentId(),
      updatedAt: serverTimestamp()
    });
    batch.delete(doc(admin, "visitSlots", original.slotId));

    await assertFails(batch.commit());

    const appointment = (await getDoc(doc(admin, "appointments", appointmentId()))).data();
    assert.equal(appointment.scheduledAt.toMillis(), original.scheduledAt.toMillis());
    assert.equal((await getDoc(doc(admin, "visitSlots", original.slotId))).exists(), true);
    assert.equal((await getDoc(doc(admin, "visitSlots", replacementSlotId))).exists(), false);
  });

  test("[pre-defense] unauthenticated adopter workflow mutation is denied", async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(setDoc(doc(db, "applications", applicationId()), validApplication()));
  });

  test("[pre-defense] authenticated unverified adopter cannot create an application", async () => {
    await assertFails(setDoc(doc(unverifiedUserDb(), "applications", applicationId()), validApplication()));
  });

  test("[pre-defense] unverified adopter cannot submit Home Visit availability", async () => {
    await requestCanonicalAvailability();
    await assertFails(updateDoc(
      doc(unverifiedUserDb(), "applications", applicationId()),
      availabilitySubmissionFields()
    ));
  });

  test("[pre-defense] unverified adopter cannot confirm a Home Visit", async () => {
    const proposal = await prepareCanonicalProposal();
    const db = unverifiedUserDb();
    const batch = writeBatch(db);
    batch.update(doc(db, "appointments", appointmentId()), {
      status: "scheduled", confirmedAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    batch.update(doc(db, "applications", applicationId()), {
      status: "home_visit_scheduled", visitScheduledAt: proposal.scheduledAt,
      activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    await assertFails(batch.commit());
  });

  test("[pre-defense] unverified adopter cannot request reschedule or cancellation", async () => {
    await prepareCanonicalProposal();
    await assertFails(homeVisitChangeRequestBatch(unverifiedUserDb(), "reschedule").commit());
    await assertFails(homeVisitChangeRequestBatch(unverifiedUserDb(), "cancel").commit());
  });

  test("[pre-defense] verified normal adopter can perform allowed workflow actions", async () => {
    await assertSucceeds(setDoc(doc(userDb(), "applications", applicationId()), validApplication()));
    await markApplicationReviewing(adminDb());
    await updateDoc(doc(adminDb(), "applications", applicationId()), {
      homeVisitAvailabilityStatus: "requested",
      homeVisitAvailabilityRequestedAt: serverTimestamp(),
      homeVisitAvailabilityRequestedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    await assertSucceeds(updateDoc(doc(userDb(), "applications", applicationId()), availabilitySubmissionFields()));
  });

  test("[pre-defense] admin workflow remains authorized", async () => {
    await createValidApplication();
    await assertSucceeds(markApplicationReviewing(adminDb()));
  });

  test("[pre-defense] adopter can submit availability during the valid stage", async () => {
    await requestCanonicalAvailability();
    await assertSucceeds(submitCanonicalAvailability());
  });

  test("[pre-defense] availability cannot be rewritten while appointment is proposed", async () => {
    await prepareCanonicalProposal();
    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), availabilitySubmissionFields([
      { date: currentHomeVisitOptions()[0].date, availableFrom: "08:00", availableUntil: "09:00" },
      { date: currentHomeVisitOptions()[0].date, availableFrom: "18:00", availableUntil: "20:00" }
    ])));
  });

  test("[pre-defense] availability cannot be rewritten while appointment is scheduled", async () => {
    await confirmCanonicalProposal();
    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), availabilitySubmissionFields()));
  });

  test("[pre-defense] availability cannot be rewritten while reschedule is requested", async () => {
    await confirmCanonicalProposal();
    await homeVisitChangeRequestBatch(userDb(), "reschedule").commit();
    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), availabilitySubmissionFields()));
  });

  test("[reschedule-ux] proposed visit accepts one replacement option with optional empty notes", async () => {
    await prepareCanonicalProposal();
    await assertSucceeds(homeVisitChangeRequestTransaction(userDb(), "reschedule", ""));
    const appointment = (await getDoc(doc(userDb(), "appointments", appointmentId()))).data();
    assert.equal(appointment.status, "reschedule_requested");
    assert.deepEqual(appointment.replacementAvailabilityOptions, replacementHomeVisitOptions());
  });

  test("[reschedule-ux] reschedule request without replacement availability is denied", async () => {
    await prepareCanonicalProposal();
    const adopter = userDb();
    const batch = writeBatch(adopter);
    batch.update(doc(adopter, "appointments", appointmentId()), {
      status: "reschedule_requested", requestType: "reschedule", requestStatus: "pending",
      requestNote: "", requestedAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    batch.update(doc(adopter, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(adopter, "visitSlots", visitSlotId()));
    await assertFails(batch.commit());
  });

  test("[reschedule-ux] malformed replacement availability is denied", async () => {
    await prepareCanonicalProposal();
    const adopter = userDb();
    const batch = writeBatch(adopter);
    batch.update(doc(adopter, "appointments", appointmentId()), {
      status: "reschedule_requested", requestType: "reschedule", requestStatus: "pending", requestNote: "",
      replacementAvailabilityOptions: [{ date: currentHomeVisitOptions()[0].date, availableFrom: "17:00", availableUntil: "09:00" }],
      requestedAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    batch.update(doc(adopter, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(adopter, "visitSlots", visitSlotId()));
    await assertFails(batch.commit());
  });

  test("[pre-defense] rejected availability rewrite preserves the existing snapshot", async () => {
    const proposal = await prepareCanonicalProposal();
    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), availabilitySubmissionFields([
      { date: proposal.availabilityOptions[0].date, availableFrom: "07:00", availableUntil: "08:00" },
      { date: proposal.availabilityOptions[0].date, availableFrom: "19:00", availableUntil: "20:00" }
    ])));
    const [application, appointment] = await Promise.all([
      getDoc(doc(userDb(), "applications", applicationId())),
      getDoc(doc(userDb(), "appointments", appointmentId()))
    ]);
    assert.deepEqual(application.data().homeVisitAvailabilityOptions, proposal.availabilityOptions);
    assert.deepEqual(appointment.data().availabilityOptions, proposal.availabilityOptions);
  });

  test("[pre-defense] proposed appointment cannot become unable to complete", async () => {
    await prepareCanonicalProposal();
    await assertFails(unableToCompleteBatch(adminDb()).commit());
  });

  test("[pre-defense] future scheduled appointment cannot become unable to complete", async () => {
    await confirmCanonicalProposal();
    await assertFails(unableToCompleteBatch(adminDb()).commit());
  });

  test("[pre-defense] due scheduled appointment can become unable to complete", async () => {
    await confirmCanonicalProposal();
    await makeCanonicalScheduleDue();
    await assertSucceeds(unableToCompleteBatch(adminDb()).commit());
  });

  test("[pre-defense] adopter cannot mark a visit unable to complete", async () => {
    await confirmCanonicalProposal();
    await makeCanonicalScheduleDue();
    await assertFails(unableToCompleteBatch(userDb()).commit());
  });
});

describe("canonical Home Visit workflow", () => {
  test("adopter Home Visits page loads owned active appointments directly when the collection query is unsafe", async () => {
    await prepareCanonicalProposal();
    const { legacyAppointmentId } = await seedOwnedLegacyInternalAppointment("legacy-home-visits");
    const adopter = userDb();

    const appointments = await readAppointmentsFromOwnedApplications(adopter, USER_ID);

    assert.deepEqual(appointments.map((appointment) => appointment.id), [appointmentId()]);
    await assertFails(getDoc(doc(adopter, "appointments", legacyAppointmentId)));
  });

  test("adopter dashboard derives direct appointment reads from its limited owned application set", async () => {
    await completeCanonicalEvaluation("suitable");
    const { legacyAppointmentId } = await seedOwnedLegacyInternalAppointment("legacy-dashboard");
    const adopter = userDb();

    const appointments = await readAppointmentsFromOwnedApplications(adopter, USER_ID, 20);

    assert.deepEqual(appointments.map((appointment) => appointment.id), [appointmentId()]);
    await assertFails(getDoc(doc(adopter, "appointments", legacyAppointmentId)));
    await assertFails(getDoc(doc(adopter, "homeEvaluations", appointmentId())));
  });

  test("admin requests availability and only the owning adopter can submit two or three current options", async () => {
    await createValidApplication();
    await markApplicationReviewing(adminDb());
    await updateDoc(doc(adminDb(), "applications", applicationId()), {
      homeVisitAvailabilityStatus: "requested",
      homeVisitAvailabilityRequestedAt: serverTimestamp(),
      homeVisitAvailabilityRequestedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    const payload = {
      homeVisitAvailabilityStatus: "submitted",
      homeVisitAvailabilityOptions: currentHomeVisitOptions(),
      homeVisitSchedulingNotes: "Call on arrival.",
      homeVisitAddressConfirmed: true,
      confirmedHomeVisitAddress: "123 Sanctuary Road, Ulaanbaatar",
      confirmedContactNumber: "+976 9911 2233",
      homeVisitAddressConfirmedAt: serverTimestamp(),
      homeVisitAvailabilitySubmittedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
    await assertFails(updateDoc(doc(userDb(OTHER_USER_ID), "applications", applicationId()), payload));
    await assertSucceeds(updateDoc(doc(userDb(), "applications", applicationId()), payload));
  });

  test("rejects malformed or single-option current availability", async () => {
    await createValidApplication();
    await markApplicationReviewing(adminDb());
    await updateDoc(doc(adminDb(), "applications", applicationId()), {
      homeVisitAvailabilityStatus: "requested",
      homeVisitAvailabilityRequestedAt: serverTimestamp(),
      homeVisitAvailabilityRequestedBy: ADMIN_ID,
      updatedAt: serverTimestamp()
    });
    await assertFails(updateDoc(doc(userDb(), "applications", applicationId()), {
      homeVisitAvailabilityStatus: "submitted",
      homeVisitAvailabilityOptions: [{ date: "tomorrow", availableFrom: "17:00", availableUntil: "09:00" }],
      homeVisitSchedulingNotes: "",
      homeVisitAddressConfirmed: true,
      confirmedHomeVisitAddress: "123 Sanctuary Road",
      confirmedContactNumber: "+976 9911 2233",
      homeVisitAddressConfirmedAt: serverTimestamp(),
      homeVisitAvailabilitySubmittedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
  });

  test("admin proposes a Home Visit without prematurely scheduling the application", async () => {
    await assertSucceeds(prepareCanonicalProposal());
    assert.equal((await getDoc(doc(adminDb(), "appointments", appointmentId()))).data().status, "proposed");
    assert.equal((await getDoc(doc(adminDb(), "applications", applicationId()))).data().status, "reviewing");
  });

  test("another adopter cannot read the address snapshot or confirm the proposal", async () => {
    const proposal = await prepareCanonicalProposal();
    await assertFails(getDoc(doc(userDb(OTHER_USER_ID), "appointments", appointmentId())));
    const other = userDb(OTHER_USER_ID);
    const batch = writeBatch(other);
    batch.update(doc(other, "appointments", appointmentId()), { status: "scheduled", confirmedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    batch.update(doc(other, "applications", applicationId()), { status: "home_visit_scheduled", visitScheduledAt: proposal.scheduledAt, activeAppointmentId: appointmentId(), updatedAt: serverTimestamp() });
    await assertFails(batch.commit());
  });

  test("owning adopter confirms a proposal atomically", async () => {
    await assertSucceeds(confirmCanonicalProposal());
    assert.equal((await getDoc(doc(userDb(), "appointments", appointmentId()))).data().status, "scheduled");
    assert.equal((await getDoc(doc(userDb(), "applications", applicationId()))).data().status, "home_visit_scheduled");
  });

  test("reschedule request releases the slot and keeps the application active", async () => {
    await confirmCanonicalProposal();
    const adopter = userDb();
    const batch = writeBatch(adopter);
    batch.update(doc(adopter, "appointments", appointmentId()), {
      status: "reschedule_requested", requestType: "reschedule", requestStatus: "pending",
      requestNote: "The proposed time no longer works.", replacementAvailabilityOptions: replacementHomeVisitOptions(),
      requestedAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    batch.update(doc(adopter, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(adopter, "visitSlots", visitSlotId()));
    await assertSucceeds(batch.commit());
    assert.equal((await getDoc(doc(adopter, "applications", applicationId()))).data().status, "reviewing");
    assert.equal((await getDoc(doc(adminDb(), "visitSlots", visitSlotId()))).exists(), false);
  });

  test("appointment cancellation request releases the slot without withdrawing the application", async () => {
    await confirmCanonicalProposal();
    const adopter = userDb();
    const batch = writeBatch(adopter);
    batch.update(doc(adopter, "appointments", appointmentId()), {
      status: "cancel_requested", requestType: "cancel", requestStatus: "pending",
      requestNote: "I still want to adopt, but I cannot attend this schedule.", requestedAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    batch.update(doc(adopter, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(adopter, "visitSlots", visitSlotId()));
    await assertSucceeds(batch.commit());
    assert.equal((await getDoc(doc(adopter, "applications", applicationId()))).data().status, "reviewing");
    assert.equal((await getDoc(doc(adopter, "appointments", appointmentId()))).data().status, "cancel_requested");
  });

  test("[reschedule-ux] admin can propose a replacement from the suggested availability", async () => {
    await confirmCanonicalProposal();
    const adopter = userDb();
    const requestBatch = writeBatch(adopter);
    requestBatch.update(doc(adopter, "appointments", appointmentId()), {
      status: "reschedule_requested", requestType: "reschedule", requestStatus: "pending",
      requestNote: "Please propose a later time.", replacementAvailabilityOptions: replacementHomeVisitOptions(),
      requestedAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    requestBatch.update(doc(adopter, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    requestBatch.delete(doc(adopter, "visitSlots", visitSlotId()));
    await requestBatch.commit();

    const newSlotId = visitSlotId("later");
    const newSlotKey = visitSlotKey("later");
    const newScheduledAt = visitSlotTimestamp("later");
    const admin = adminDb();
    const proposalBatch = writeBatch(admin);
    proposalBatch.update(doc(admin, "appointments", appointmentId()), {
      status: "proposed", scheduledAt: newScheduledAt, scheduleText: "Replacement Home Visit proposal",
      availabilityOptions: replacementHomeVisitOptions(),
      slotId: newSlotId, slotKey: newSlotKey, proposedAt: serverTimestamp(), proposedBy: ADMIN_ID,
      confirmedAt: null, requestType: null, requestStatus: null, requestNote: null,
      requestedAt: null, requestResolvedAt: null, updatedAt: serverTimestamp()
    });
    proposalBatch.set(doc(admin, "visitSlots", newSlotId), {
      appointmentId: appointmentId(), applicationId: applicationId(), slotKey: newSlotKey,
      scheduledAt: newScheduledAt, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    proposalBatch.update(doc(admin, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    await assertSucceeds(proposalBatch.commit());
    const replacement = (await getDoc(doc(admin, "appointments", appointmentId()))).data();
    assert.equal(replacement.status, "proposed");
    assert.deepEqual(replacement.availabilityOptions, replacementHomeVisitOptions());
  });

  test("admin and adopter cannot complete a Home Visit before scheduledAt", async () => {
    await confirmCanonicalProposal();
    const admin = adminDb();
    const batch = writeBatch(admin);
    batch.update(doc(admin, "appointments", appointmentId()), evaluationFields("suitable"));
    batch.set(doc(admin, "homeEvaluations", appointmentId()), internalEvaluationFields("suitable"));
    batch.update(doc(admin, "applications", applicationId()), {
      status: "home_visit_completed", visitCompletedAt: serverTimestamp(), activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(admin, "visitSlots", visitSlotId()));
    await assertFails(batch.commit());
    await assertFails(updateDoc(doc(userDb(), "appointments", appointmentId()), evaluationFields("suitable")));
  });

  test("an adopter cannot create an evaluation even after the scheduled time", async () => {
    await confirmCanonicalProposal();
    await makeCanonicalScheduleDue();
    const adopter = userDb();
    const batch = writeBatch(adopter);
    batch.update(doc(adopter, "appointments", appointmentId()), evaluationFields("suitable"));
    batch.set(doc(adopter, "homeEvaluations", appointmentId()), internalEvaluationFields("suitable", USER_ID));
    batch.update(doc(adopter, "applications", applicationId()), {
      status: "home_visit_completed", visitCompletedAt: serverTimestamp(), activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(adopter, "visitSlots", visitSlotId()));
    await assertFails(batch.commit());
  });

  test("authorized admin evaluation records structured fields and suitable result permits approval", async () => {
    await assertSucceeds(completeCanonicalEvaluation("suitable"));
    const appointment = (await getDoc(doc(adminDb(), "appointments", appointmentId()))).data();
    const evaluation = (await getDoc(doc(adminDb(), "homeEvaluations", appointmentId()))).data();
    assert.equal(appointment.status, "completed");
    assert.equal(appointment.evaluationMessage, "Your Home Visit is complete. HALAS will now make the final application decision.");
    assert.equal("evaluationNotes" in appointment, false);
    assert.equal(evaluation.evaluationResult, "suitable");
    assert.equal(evaluation.evaluatedBy, ADMIN_ID);
    await assertSucceeds(getDoc(doc(userDb(), "appointments", appointmentId())));
    await assertSucceeds(getDocs(query(
      collection(userDb(), "appointments"),
      where("userId", "==", USER_ID)
    )));
    await assertFails(getDoc(doc(userDb(), "homeEvaluations", appointmentId())));
    await assertSucceeds(automaticApprovalBatch(adminDb()).commit());
    assert.equal((await getDoc(doc(adminDb(), "pets", PET_ID))).data().status, "reserved");
  });

  test("adopters cannot read legacy records that still embed staff assessment fields", async () => {
    await confirmCanonicalProposal();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), "appointments", appointmentId()), {
        type: deleteField(),
        staffObservations: "Staff-only legacy assessment detail."
      });
    });
    await assertFails(getDoc(doc(userDb(), "appointments", appointmentId())));
    await assertSucceeds(getDoc(doc(adminDb(), "appointments", appointmentId())));
  });

  test("suitable evaluation permits approval while follow-up blocks it", async () => {
    await completeCanonicalEvaluation("follow_up");
    const admin = adminDb();
    const blocked = writeBatch(admin);
    blocked.update(doc(admin, "applications", applicationId()), { status: "approved", updatedAt: serverTimestamp() });
    blocked.update(doc(admin, "pets", PET_ID), { status: "reserved", adoptionStatus: "reserved", activeAdoptionId: applicationId(), reservedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    blocked.set(doc(admin, "adoptions", applicationId()), {
      applicationId: applicationId(), petId: PET_ID, adopterId: USER_ID, approvalDate: serverTimestamp(), handoverDate: null,
      status: "pending_handover", completedAt: null, completedBy: null, cancelledAt: null, cancelledBy: null, cancellationReason: "", updatedAt: serverTimestamp()
    });
    await assertFails(blocked.commit());
  });

  test("unsuitable evaluation blocks approval but preserves the admin rejection path", async () => {
    await completeCanonicalEvaluation("unsuitable");
    await assertFails(automaticApprovalBatch(adminDb()).commit());
    await assertSucceeds(updateDoc(
      doc(adminDb(), "applications", applicationId()),
      rejectionFields("The observed environment is not suitable for this pet.")
    ));
    assert.equal((await getDoc(doc(adminDb(), "applications", applicationId()))).data().status, "rejected");
  });

  test("unable-to-complete keeps the application active and requires immutable historical details", async () => {
    await confirmCanonicalProposal();
    await makeCanonicalScheduleDue();
    const admin = adminDb();
    const batch = writeBatch(admin);
    batch.update(doc(admin, "appointments", appointmentId()), {
      status: "unable_to_complete",
      unableToCompleteAt: serverTimestamp(),
      unableToCompleteBy: ADMIN_ID,
      unableToCompleteReason: "The applicant was unavailable at the confirmed time.",
      updatedAt: serverTimestamp()
    });
    batch.update(doc(admin, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, visitCompletedAt: null,
      activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(admin, "visitSlots", visitSlotId()));
    await assertSucceeds(batch.commit());
    assert.equal((await getDoc(doc(admin, "applications", applicationId()))).data().status, "reviewing");
  });

  test("Home Visit closure cannot rewrite the address snapshot", async () => {
    await confirmCanonicalProposal();
    const admin = adminDb();
    const batch = writeBatch(admin);
    batch.update(doc(admin, "appointments", appointmentId()), {
      status: "cancelled",
      cancelledAt: serverTimestamp(), cancelledBy: ADMIN_ID,
      cancellationReason: "Shelter staff emergency.",
      homeVisitAddressSnapshot: "Tampered address",
      updatedAt: serverTimestamp()
    });
    batch.update(doc(admin, "applications", applicationId()), {
      status: "reviewing", visitScheduledAt: null, visitCompletedAt: null,
      activeAppointmentId: appointmentId(), updatedAt: serverTimestamp()
    });
    batch.delete(doc(admin, "visitSlots", visitSlotId()));
    await assertFails(batch.commit());
  });

  test("address snapshot stays unchanged after the adopter edits their profile", async () => {
    await prepareCanonicalProposal();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "users", USER_ID), { uid: USER_ID, role: "user", completeAddress: "New Address" });
    });
    const visit = await getDoc(doc(userDb(), "appointments", appointmentId()));
    assert.equal(visit.data().homeVisitAddressSnapshot, "123 Sanctuary Road, Ulaanbaatar");
  });

  test("canonical Home Visit history cannot be deleted by adopters or admins", async () => {
    await prepareCanonicalProposal();
    await assertFails(deleteDoc(doc(userDb(), "appointments", appointmentId())));
    await assertFails(deleteDoc(doc(adminDb(), "appointments", appointmentId())));
  });
});
