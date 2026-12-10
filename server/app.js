import { createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  APPLICANT_COOKIE_NAME,
  REVIEWER_COOKIE_NAME,
  bearerTokenMatches,
  clearCookie,
  createSignedCookieCodec,
  parseCookieHeader,
  serializeCookie,
  validateReviewerSecret,
} from "./recruitment-access.js";
import { inspectRecruitmentAudio } from "./recruitment-audio.js";
import { createAdminPasswordAuth, validateAdminPasswordHash } from "./recruitment-admin-auth.js";
import { createRecruitmentDatabase } from "./recruitment-db.js";
import { createRecruitmentEmailSender } from "./recruitment-email.js";
import { createCoachRegistrationRuntime } from "./coach-registration.js";
import { createInvitationRequests } from "./invitation-requests.js";
import { createRecruitmentService } from "./recruitment-service.js";
import { createInvitationCodeValidator } from "./invitation-code-validation.js";
import { createRecruitmentMonitor, mountRecruitmentMonitorRoutes } from "./recruitment-monitor.js";
import { createRecruitmentChatReview, mountRecruitmentChatReviewRoutes } from "./recruitment-chat-review.js";
import {
  createRecruitmentStorage,
  DEFAULT_MAX_AUDIO_BYTES,
  resolveRecruitmentDataRoot,
} from "./recruitment-storage.js";

const DEFAULT_REVIEWER_SESSION_MINUTES = 20;

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function noStore(res) {
  res.set({
    "Cache-Control": "private, no-store, no-cache, must-revalidate",
    Pragma: "no-cache",
    Expires: "0",
    "X-Content-Type-Options": "nosniff",
  });
}

function nonNegativeCount(value, fallback = 0) {
  if (value === undefined || value === null || value === "") return fallback;
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : fallback;
}

function reviewerTotals(controls, queue, history) {
  const pendingTotal = nonNegativeCount(controls.current?.pendingCount, queue.length);
  const processedCounts = [controls.current?.processedCount, controls.previous?.processedCount]
    .filter((value) => value !== undefined && value !== null && value !== "");
  const processedTotal = processedCounts.length
    ? processedCounts.reduce((total, value) => total + nonNegativeCount(value), 0)
    : history.length;
  return { pendingTotal, processedTotal };
}

function cookiePayload(req, cookieName, cookieCodec) {
  const cookies = parseCookieHeader(req.headers.cookie);
  return cookieCodec.unseal(cookies[cookieName]);
}

function safeReviewerSessionMinutes(value) {
  const minutes = Number(value || DEFAULT_REVIEWER_SESSION_MINUTES);
  return Number.isFinite(minutes) ? Math.max(5, Math.min(60, Math.floor(minutes))) : DEFAULT_REVIEWER_SESSION_MINUTES;
}

function parseRange(rangeHeader, size) {
  const value = String(rangeHeader || "").trim();
  if (!value) return null;
  if (value.includes(",")) return { invalid: true };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return { invalid: true };

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return { invalid: true };
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (
    !Number.isInteger(start)
    || !Number.isInteger(end)
    || start < 0
    || end < start
    || start >= size
  ) {
    return { invalid: true };
  }
  return { start, end: Math.min(end, size - 1) };
}

function streamReviewerAudio(req, res, audio) {
  const pipeAudio = (options) => {
    const stream = createReadStream(audio.filePath, options);
    // A reviewer may remove a recording after stat() but before open(). A lost
    // file or disconnected listener must fail this stream, not the process.
    stream.on("error", () => res.destroy());
    res.once("close", () => stream.destroy());
    stream.pipe(res);
  };
  const commonHeaders = {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Disposition": "inline",
    "Content-Type": audio.mimeType,
    "X-Content-Type-Options": "nosniff",
  };
  const range = parseRange(req.headers.range, audio.fileSize);
  if (range?.invalid) {
    res.status(416).set({ ...commonHeaders, "Content-Range": `bytes */${audio.fileSize}` }).end();
    return;
  }
  if (range) {
    res.status(206).set({
      ...commonHeaders,
      "Content-Range": `bytes ${range.start}-${range.end}/${audio.fileSize}`,
      "Content-Length": String(range.end - range.start + 1),
    });
    pipeAudio({ start: range.start, end: range.end });
    return;
  }
  res.status(200).set({ ...commonHeaders, "Content-Length": String(audio.fileSize) });
  pipeAudio();
}

function recruitmentErrorHandler(error, _req, res, next) {
  if (res.headersSent) return next(error);
  const multerLimit = error?.code === "LIMIT_FILE_SIZE";
  const statusCode = multerLimit
    ? 413
    : Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode <= 599
      ? error.statusCode
      : 500;
  const safeOperationalMessage = error?.code === "outcome_email_not_configured";
  const publicMessage = statusCode >= 500 && !safeOperationalMessage
    ? "Recruitment is temporarily unavailable."
    : multerLimit
      ? "The voice recording is too large."
      : String(error?.message || "The request could not be completed.");
  return res.status(statusCode).json({
    ok: false,
    code: multerLimit ? "audio_too_large" : String(error?.code || "recruitment_error"),
    message: publicMessage,
  });
}

export function mountRecruitmentRoutes(app, options) {
  const {
    express,
    multer,
    service,
    cookieCodec,
    reviewerSecret,
    adminPasswordHash,
    reviewerNow = Date.now,
    secureCookies = process.env.NODE_ENV === "production",
    reviewerSessionMinutes = DEFAULT_REVIEWER_SESSION_MINUTES,
    maxAudioBytes = DEFAULT_MAX_AUDIO_BYTES,
    staticDirectory = "",
    audioInspector = inspectRecruitmentAudio,
    coachRegistrationRuntime = null,
    invitationRequests = null,
    recruitmentMonitor = null,
    recruitmentMonitorToken = "",
    recruitmentChatReview = null,
    recruitmentReviewWriteToken = "",
  } = options;
  if (!app || !express || !multer || !service || !cookieCodec) {
    throw new Error("Express, Multer, service, and cookie codec are required.");
  }

  const reviewerTtlMinutes = safeReviewerSessionMinutes(reviewerSessionMinutes);
  const adminPasswordAuth = createAdminPasswordAuth({ passwordHash: adminPasswordHash, now: reviewerNow });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxAudioBytes,
      files: 1,
      fields: 8,
      fieldSize: 16 * 1024,
    },
  });

  const establishReviewerSession = (res) => {
    const expiresAt = new Date(Number(reviewerNow()) + reviewerTtlMinutes * 60_000);
    const payload = {
      v: 1,
      kind: "reviewer",
      exp: Math.floor(expiresAt.getTime() / 1000),
    };
    res.set("Set-Cookie", serializeCookie(REVIEWER_COOKIE_NAME, cookieCodec.seal(payload), {
      secure: secureCookies,
      expires: expiresAt,
      maxAgeSeconds: reviewerTtlMinutes * 60,
    }));
  };

  app.disable("x-powered-by");
  coachRegistrationRuntime?.mount(app, { express, multer });
  invitationRequests?.mount(app, { express });
  mountRecruitmentMonitorRoutes(app, {
    monitor: recruitmentMonitor, token: recruitmentMonitorToken, streamAudio: streamReviewerAudio,
  });
  mountRecruitmentChatReviewRoutes(app, {
    express, review: recruitmentChatReview, token: recruitmentReviewWriteToken, readToken: recruitmentMonitorToken,
  });
  app.post("/api/recruitment/reviewer/login", (req, res, next) => {
    noStore(res);
    if (!req.is("application/json")) {
      return res.status(415).json({ ok: false, code: "admin_login_json_required", message: "Use a JSON login request." });
    }
    return next();
  }, express.json({ limit: "1kb", strict: true }), asyncRoute(async (req, res) => {
    const result = await adminPasswordAuth.authenticate(req.body?.password);
    if (!result.ok) {
      if (result.retryAfterSeconds) res.set("Retry-After", String(result.retryAfterSeconds));
      return res.status(result.statusCode).json({ ok: false, code: result.code, message: result.message });
    }
    establishReviewerSession(res);
    return res.json({ ok: true, redirectTo: "/assessment" });
  }), (error, _req, res, next) => {
    if (error?.type === "entity.parse.failed" || error?.type === "entity.too.large") {
      return res.status(error.type === "entity.too.large" ? 413 : 400)
        .json({ ok: false, code: "invalid_admin_login_request", message: "Invalid login request." });
    }
    return next(error);
  });

  app.post(["/api/recruitment/unlock", "/api/recruitment/applicant/unlock"], (req, res, next) => {
    noStore(res);
    if (adminPasswordHash && !req.is("application/json")) {
      return res.status(415).json({ ok: false, code: "login_json_required", message: "Use a JSON login request." });
    }
    return next();
  }, express.json({ limit: "1kb", strict: true }), asyncRoute(async (req, res) => {
    const adminResult = await adminPasswordAuth.authenticate(req.body?.password);
    if (adminResult.ok) {
      establishReviewerSession(res);
      return res.json({ ok: true, role: "reviewer", redirectTo: "/assessment" });
    }

    let result;
    try {
      // An exhausted admin budget must never prevent a genuine applicant from
      // using their window password. All window checks remain in the service.
      result = await service.unlockApplicant(req.body?.password);
    } catch (error) {
      if (adminResult.statusCode === 429) {
        res.set("Retry-After", String(adminResult.retryAfterSeconds));
        return res.status(429).json({ ok: false, code: "login_rate_limited", message: "Too many attempts. Please try again later." });
      }
      throw error;
    }
    adminResult.releaseApplicantAttempt?.();
    const nowMs = Date.now();
    res.set("Set-Cookie", serializeCookie(
      APPLICANT_COOKIE_NAME,
      cookieCodec.seal(result.sessionPayload),
      {
        secure: secureCookies,
        expires: result.expiresAt,
        maxAgeSeconds: Math.max(0, Math.floor((result.expiresAt.getTime() - nowMs) / 1000)),
      },
    ));
    return res.json({ ok: true, unlocked: true, state: "open", cohort: result.cohort });
  }), (error, _req, res, next) => {
    if (error?.type === "entity.parse.failed" || error?.type === "entity.too.large") {
      return res.status(error.type === "entity.too.large" ? 413 : 400)
        .json({ ok: false, code: "invalid_login_request", message: "Invalid login request." });
    }
    return next(error);
  });
  app.use("/api/recruitment", express.json({ limit: "32kb", strict: true }));

  const requireReviewer = (req, res, next) => {
    const payload = cookiePayload(req, REVIEWER_COOKIE_NAME, cookieCodec);
    const nowSeconds = Math.floor(Number(reviewerNow()) / 1000);
    if (
      !payload
      || payload.v !== 1
      || payload.kind !== "reviewer"
      || !Number.isFinite(Number(payload.exp))
      || nowSeconds >= Number(payload.exp)
    ) {
      noStore(res);
      res.set("Set-Cookie", clearCookie(REVIEWER_COOKIE_NAME, { secure: secureCookies }));
      return res.status(401).json({ ok: false, code: "reviewer_session_expired", message: "Reviewer session expired." });
    }
    req.recruitmentReviewer = payload;
    return next();
  };

  const requireApplicant = (req, res, next) => {
    noStore(res);
    const payload = cookiePayload(req, APPLICANT_COOKIE_NAME, cookieCodec);
    try {
      service.validateApplicantSession(payload);
      req.recruitmentApplicantSession = payload;
      return next();
    } catch (error) {
      res.set("Set-Cookie", clearCookie(APPLICANT_COOKIE_NAME, { secure: secureCookies }));
      return next(error);
    }
  };

  app.get("/api/recruitment/health", (req, res) => {
    noStore(res);
    const health = service.healthCheck();
    return res.status(health.ok ? 200 : 503).json(health);
  });

  app.get("/health", (_req, res) => {
    noStore(res);
    const health = service.healthCheck();
    return res.status(health.ok ? 200 : 503).json(health);
  });

  app.get(["/api/recruitment/status", "/api/recruitment/applicant/status"], (req, res) => {
    noStore(res);
    const payload = cookiePayload(req, APPLICANT_COOKIE_NAME, cookieCodec);
    const result = service.getApplicantStatus(payload);
    if (!result.unlocked && parseCookieHeader(req.headers.cookie)[APPLICANT_COOKIE_NAME]) {
      res.set("Set-Cookie", clearCookie(APPLICANT_COOKIE_NAME, { secure: secureCookies }));
    }
    return res.json({ ok: true, ...result });
  });

  app.post(
    ["/api/recruitment/applications", "/api/recruitment/applicant/applications"],
    requireApplicant,
    upload.single("audio"),
    asyncRoute(async (req, res) => {
        noStore(res);
        if (!req.file?.buffer) {
          return res.status(400).json({ ok: false, code: "audio_required", message: "A voice recording is required." });
        }
        const inspectedAudio = await audioInspector(req.file.buffer, req.file.mimetype);
        const result = service.submitApplication({
          sessionPayload: req.recruitmentApplicantSession,
          fullName: req.body?.fullName,
          email: req.body?.email,
          linkedinUrl: req.body?.linkedinUrl ?? req.body?.linkedin,
          // The uploaded container is authoritative; the client value is accepted
          // only as an input-contract field and never used for enforcement/storage.
          audioDurationSeconds: inspectedAudio.durationSeconds,
          audioBuffer: req.file.buffer,
          audioMimeType: req.file.mimetype,
        });
        return res.status(201).json(result);
    }),
  );

  app.post("/api/recruitment/reviewer/session", (req, res) => {
    noStore(res);
    if (!bearerTokenMatches(req.headers.authorization, reviewerSecret)) {
      return res.status(401).json({ ok: false, code: "invalid_reviewer_secret", message: "Reviewer access denied." });
    }
    establishReviewerSession(res);
    return res.redirect(303, "/assessment");
  });

  app.get("/assessment/:reviewerSecret", (req, res) => {
    noStore(res);
    res.set("Referrer-Policy", "no-referrer");
    if (bearerTokenMatches(`Bearer ${req.params.reviewerSecret}`, reviewerSecret)) {
      establishReviewerSession(res);
    } else {
      res.set("Set-Cookie", clearCookie(REVIEWER_COOKIE_NAME, { secure: secureCookies }));
    }
    return res.redirect(303, "/assessment");
  });

  app.post("/api/recruitment/reviewer/logout", requireReviewer, (req, res) => {
    noStore(res);
    res.set("Set-Cookie", clearCookie(REVIEWER_COOKIE_NAME, { secure: secureCookies }));
    return res.status(204).end();
  });

  app.get("/api/recruitment/reviewer/applications", requireReviewer, (req, res) => {
    noStore(res);
    const applications = service.listPendingApplications(req.query.limit);
    const processedApplications = service.listProcessedApplications(req.query.limit);
    const controls = service.listCohortControls();
    return res.json({
      ok: true,
      applications,
      pendingApplications: applications,
      processedApplications,
      ...reviewerTotals(controls, applications, processedApplications),
    });
  });

  app.get("/api/recruitment/reviewer/state", requireReviewer, (req, res) => {
    noStore(res);
    const queue = service.listPendingApplications(req.query.limit);
    const history = service.listProcessedApplications(req.query.limit);
    const controls = service.listCohortControls();
    return res.json({
      ok: true,
      authenticated: true,
      currentCohort: controls.current,
      previousCohort: controls.previous,
      queue,
      current: queue[0] || null,
      history,
      ...reviewerTotals(controls, queue, history),
    });
  });

  app.get("/api/recruitment/reviewer/applications/:applicationId/audio", requireReviewer, (req, res, next) => {
    try {
      const audio = service.getReviewerAudio(req.params.applicationId);
      return streamReviewerAudio(req, res, audio);
    } catch (error) {
      return next(error);
    }
  });

  app.post("/api/recruitment/reviewer/applications/:applicationId/decision", requireReviewer, asyncRoute(async (req, res) => {
    noStore(res);
    const result = await service.decideApplication(req.params.applicationId, req.body?.decision);
    return res.json({ ok: true, ...result });
  }));

  const teamDecisionPath = "/api/recruitment/reviewer/applications/:applicationId/team-decision";
  const requireTeamDecisionRequest = (req, res, next) => {
    noStore(res);
    if (!req.is("application/json")) {
      return res.status(415).json({ ok: false, code: "team_decision_json_required", message: "Use a JSON decision request." });
    }
    const expectedOrigin = `${secureCookies ? "https" : req.protocol}://${req.get("Host")}`;
    if (
      req.get("Origin") !== expectedOrigin
      || (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")
    ) {
      return res.status(403).json({
        ok: false,
        code: "team_decision_origin",
        message: "Open the assessment page on the Patch website and try again.",
      });
    }
    return next();
  };

  app.post(teamDecisionPath, requireReviewer, requireTeamDecisionRequest, asyncRoute(async (req, res) => {
    const result = await service.decideTeamApplication(req.params.applicationId, req.body?.decision, req.body?.confirmSent);
    return res.json({ ok: true, ...result });
  }));

  app.delete(teamDecisionPath, requireReviewer, requireTeamDecisionRequest, asyncRoute(async (req, res) => {
    const result = await service.resetTeamApplication(
      req.params.applicationId,
      req.body?.expectedDecision,
      req.body?.expectedDecidedAt,
      req.body?.confirmReset,
    );
    return res.json({ ok: true, ...result });
  }));

  app.get("/api/recruitment/reviewer/cohorts", requireReviewer, (req, res) => {
    noStore(res);
    const controls = service.listCohortControls();
    return res.json({
      ok: true,
      ...controls,
      cohorts: [controls.current, controls.previous, controls.next].filter(Boolean),
      currentCohort: controls.current,
      previousCohort: controls.previous,
    });
  });

  app.put("/api/recruitment/reviewer/password", requireReviewer, asyncRoute(async (req, res) => {
    noStore(res);
    if (!req.is("application/json")) {
      return res.status(415).json({ ok: false, code: "password_change_json_required", message: "Use a JSON password request." });
    }
    const expectedOrigin = `${secureCookies ? "https" : req.protocol}://${req.get("Host")}`;
    if (req.get("Origin") !== expectedOrigin
      || (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")) {
      return res.status(403).json({
        ok: false,
        code: "password_change_origin",
        message: "Open the assessment page on the Patch website and try again.",
      });
    }
    return res.json({ ok: true, ...await service.changeApplicantPassword(req.body || {}) });
  }));

  app.post("/api/recruitment/reviewer/cohorts/next", requireReviewer, asyncRoute(async (req, res) => {
    noStore(res);
    const cohort = await service.createNextCohort(req.body || {});
    return res.status(201).json({ ok: true, cohort });
  }));

  app.post("/api/recruitment/reviewer/cohorts", requireReviewer, asyncRoute(async (req, res) => {
    noStore(res);
    const result = await service.createAndActivateCohort(req.body || {});
    return res.status(201).json({ ok: true, ...result, cohort: result.current });
  }));

  app.delete("/api/recruitment/reviewer/cohorts/:cohortId", requireReviewer, (req, res, next) => {
    try {
      noStore(res);
      if (req.body?.confirm !== true) {
        return res.status(400).json({
          ok: false,
          code: "cohort_deletion_confirmation_required",
          message: "Confirm removal of the active application window.",
        });
      }
      return res.json({ ok: true, ...service.deleteCurrentCohort(req.params.cohortId) });
    } catch (error) {
      return next(error);
    }
  });

  app.post("/api/recruitment/reviewer/cohorts/activate-next", requireReviewer, (req, res, next) => {
    try {
      noStore(res);
      if (req.body?.confirm !== true) {
        return res.status(400).json({
          ok: false,
          code: "cohort_activation_confirmation_required",
          message: "Confirm activation of the prepared application window.",
        });
      }
      return res.json({ ok: true, ...service.activateNextCohort() });
    } catch (error) {
      return next(error);
    }
  });

  app.post("/api/recruitment/reviewer/cohorts/:cohortId/activate", requireReviewer, (req, res, next) => {
    try {
      noStore(res);
      if (req.body?.confirm !== true) {
        return res.status(400).json({
          ok: false,
          code: "cohort_activation_confirmation_required",
          message: "Confirm activation of the prepared application window.",
        });
      }
      return res.json({ ok: true, ...service.activateNextCohort(req.params.cohortId) });
    } catch (error) {
      return next(error);
    }
  });

  app.use("/api/recruitment", (_req, res) => {
    noStore(res);
    return res.status(404).json({ ok: false, code: "recruitment_route_missing", message: "Not found." });
  });

  app.get(/^\/coach-application\/?$/, (_req, res) => {
    noStore(res);
    return res.status(404).type("text").send("Not found.");
  });

  if (staticDirectory) {
    const absoluteStaticDirectory = path.resolve(staticDirectory);
    app.use(express.static(absoluteStaticDirectory, { index: "index.html", fallthrough: true }));
    const indexPath = path.join(absoluteStaticDirectory, "index.html");
    app.use((req, res, next) => {
      if (req.method !== "GET" || req.path.startsWith("/api/")) return next();
      return res.sendFile(indexPath);
    });
  }

  app.use(recruitmentErrorHandler);
  return app;
}

async function resolveHttpDependencies(options) {
  const expressModule = options.expressModule || await import("express");
  const multerModule = options.multerModule || await import("multer");
  return {
    express: expressModule.default || expressModule,
    multer: multerModule.default || multerModule,
  };
}

export async function createRecruitmentApp(options = {}) {
  const { express, multer } = await resolveHttpDependencies(options);
  const app = options.app || express();
  return mountRecruitmentRoutes(app, { ...options, express, multer });
}

export async function createRecruitmentRuntime(options = {}) {
  const env = options.env || process.env;
  const adminPasswordHash = validateAdminPasswordHash(options.adminPasswordHash ?? env.RECRUITMENT_ADMIN_PASSWORD_HASH);
  const dataRoot = options.dataRoot || resolveRecruitmentDataRoot(env);
  const storage = options.storage || createRecruitmentStorage({
    dataRoot,
    env,
    projectRoot: options.projectRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    maxAudioBytes: options.maxAudioBytes || Number(env.RECRUITMENT_MAX_AUDIO_BYTES) || DEFAULT_MAX_AUDIO_BYTES,
  });
  storage.initialize();
  const database = options.database || createRecruitmentDatabase({ databasePath: storage.databasePath });
  let coachRegistrationRuntime = null;
  let invitationRequests = null;
  try {
    coachRegistrationRuntime = options.coachRegistrationRuntime || createCoachRegistrationRuntime({
      env,
      dataRoot,
      fetchImpl: options.coachRegistrationFetch,
      emailClient: options.coachRegistrationEmailClient,
    });
    if (
      typeof storage.recoverInterruptedOperations === "function"
      && typeof database.listCohortMonthKeys === "function"
      && typeof database.listAudioStorageKeys === "function"
    ) {
      storage.recoverInterruptedOperations(
        database.listCohortMonthKeys(),
        database.listAudioStorageKeys(),
      );
    }
    const emailSender = options.emailSender || createRecruitmentEmailSender({
      apiKey: env.RESEND_API_KEY,
      from: env.RECRUITMENT_EMAIL_FROM,
      replyTo: env.RECRUITMENT_EMAIL_REPLY_TO,
      bookingUrl: env.RECRUITMENT_BOOKING_URL,
      client: options.resendClient,
    });
    const service = options.service || createRecruitmentService({
      database,
      storage,
      emailSender,
      now: options.now,
      validateInvitation: createInvitationCodeValidator({ env, fetchImpl: options.fetchImpl }),
    });
    const cookieCodec = options.cookieCodec || createSignedCookieCodec(env.RECRUITMENT_COOKIE_SECRET);
    invitationRequests = createInvitationRequests({ env, databasePath: storage.databasePath, service,
      emailClient: options.invitationRequestEmailClient, now: options.now });
    const reviewerSecret = validateReviewerSecret(options.reviewerSecret || env.RECRUITMENT_REVIEWER_SECRET);
    const recruitmentMonitor = createRecruitmentMonitor({ database, service, now: options.now });
    const recruitmentChatReview = createRecruitmentChatReview({ database, bookingUrl: env.RECRUITMENT_BOOKING_URL, now: options.now });
    const app = await createRecruitmentApp({
      ...options,
      service,
      cookieCodec,
      reviewerSecret,
      adminPasswordHash,
      reviewerSessionMinutes: options.reviewerSessionMinutes || env.RECRUITMENT_REVIEWER_SESSION_MINUTES,
      secureCookies: options.secureCookies ?? env.NODE_ENV === "production",
      maxAudioBytes: storage.maxAudioBytes,
      staticDirectory: options.staticDirectory || "",
      coachRegistrationRuntime,
      invitationRequests,
      recruitmentMonitor,
      recruitmentMonitorToken: env.RECRUITMENT_MONITOR_READ_TOKEN || "",
      recruitmentChatReview,
      recruitmentReviewWriteToken: env.RECRUITMENT_REVIEW_WRITE_TOKEN || "",
    });
    let closed = false;
    return Object.freeze({
      app,
      service,
      database,
      storage,
      coachRegistration: coachRegistrationRuntime,
      close() {
        if (closed) return;
        closed = true;
        coachRegistrationRuntime.close();
        invitationRequests.close();
        database.close();
      },
    });
  } catch (error) {
    if (!options.coachRegistrationRuntime) coachRegistrationRuntime?.close();
    invitationRequests?.close();
    if (!options.database) database.close();
    throw error;
  }
}
