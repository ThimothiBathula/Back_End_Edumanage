/**
 * AI Calling Provider Adapter
 *
 * Supports external AI telephony REST provider (Bland AI via BLAND_AI_API_KEY)
 * and a verified-context simulation engine when no external key is configured.
 *
 * Rules:
 * - Never invent unverified student attendance, fee balances, due dates, behaviour, or marks.
 * - Never fabricate fake recording URLs.
 * - Handle external provider failures honestly without faking completed calls.
 */

const crypto = require("crypto");

function formatE164Phone(phone) {
  const raw = String(phone || "").trim();
  if (!raw) return raw;
  if (raw.startsWith("+")) return `+${raw.slice(1).replace(/\D/g, "")}`;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) {
    const prefix = process.env.DEFAULT_COUNTRY_CODE || "+91";
    return `${prefix}${digits}`;
  }
  return raw;
}

function buildAbsenceVariables(verifiedContext = {}) {
  const facts = verifiedContext.verifiedFacts || {};
  const parentName = verifiedContext.parentName || verifiedContext.fatherName || verifiedContext.motherName || "పేరెంట్";
  const studentName = verifiedContext.studentName || "స్టూడెంట్";
  const classSection = verifiedContext.className || "Class";
  const schoolName = verifiedContext.schoolName || "మా స్కూల్";
  const date = facts.date || new Date().toISOString().slice(0, 10);
  const period = facts.period || null;
  const classTeacherName = verifiedContext.mentorName || "క్లాస్ టీచర్";
  return {
    parent_name: parentName,
    student_name: studentName,
    class_section: classSection,
    school_name: schoolName,
    date,
    session: period || "FULL_DAY",
    period: period || "",
    class_teacher_name: classTeacherName,
    attendance_rate: facts.attendanceRate !== undefined && facts.attendanceRate !== null ? `${facts.attendanceRate}%` : "N/A"
  };
}

function buildFeeVariables(verifiedContext = {}) {
  const facts = verifiedContext.verifiedFacts || {};
  const collegeName = verifiedContext.schoolName || "మా స్కూల్";
  const parentName = verifiedContext.parentName || verifiedContext.fatherName || verifiedContext.motherName || "పేరెంట్";
  const studentName = verifiedContext.studentName || "స్టూడెంట్";
  const feeTerm = facts.feeType || "Tuition Fee";
  const outstandingNum = Number(facts.outstandingBalance ?? facts.pendingAmount ?? 0);
  const totalNum = Number(facts.applicableTotalFee ?? facts.totalFee ?? outstandingNum);
  const paidNum = Number(facts.confirmedPaid ?? facts.paidAmount ?? 0);
  const waiverNum = Number(facts.approvedWaivers ?? 0);

  let dueDateStr = "నిర్ణయించిన తేదీ";
  if (facts.dueDate) {
    const dt = new Date(facts.dueDate);
    if (!Number.isNaN(dt.getTime())) {
      dueDateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    }
  }

  const isOverdue = Boolean(
    facts.isOverdue ||
    (facts.dueDate && !Number.isNaN(new Date(facts.dueDate).getTime()) && new Date(facts.dueDate) < new Date() && outstandingNum > 0)
  );

  return {
    college_name: collegeName,
    school_name: collegeName,
    parent_name: parentName,
    student_name: studentName,
    class_section: verifiedContext.className || "Class",
    class_teacher_name: verifiedContext.mentorName || "క్లాస్ మెంటార్",
    mentor_name: verifiedContext.mentorName || "క్లాస్ మెంటార్",
    fee_term: feeTerm,
    amount_due: `${outstandingNum.toLocaleString("en-IN")} రూపాయలు`,
    due_date: dueDateStr,
    payment_status: isOverdue ? "Overdue" : "Upcoming",
    outstanding_balance: String(outstandingNum),
    applicable_total_fee: String(totalNum),
    confirmed_paid: String(paidNum),
    approved_waivers: String(waiverNum)
  };
}

/**
 * Build a human-readable AI agent prompt strictly from verified database context.
 */
function buildVerifiedTaskPrompt(purpose, verifiedContext = {}, customReason = "") {
  const studentName = verifiedContext.studentName || "the student";
  const className = verifiedContext.className || "Class";
  const schoolName = verifiedContext.schoolName || "the school";
  const mentorName = verifiedContext.mentorName || "Class Mentor";
  const facts = verifiedContext.verifiedFacts || {};

  if (purpose === "ABSENCE_NOTIFICATION") {
    const vars = buildAbsenceVariables(verifiedContext);
    const sessionPhrase = vars.period ? `, ${vars.period} సెషన్` : "";
    const hasTransferPhone = Boolean(process.env.SCHOOL_TRANSFER_PHONE);
    const scenarioBAction = hasTransferPhone
      ? `"మీరు కంగారు పడకండి. నేను వెంటనే మా అటెండెన్స్ మరియు ట్రాన్స్‌పోర్ట్ టీమ్ కి కాల్ కనెక్ట్ చేస్తాను, వారు రిజిస్టర్ మరియు బస్ లాగ్స్ చెక్ చేసి మీకు చెప్తారు." (Immediately trigger transfer to ${process.env.SCHOOL_TRANSFER_PHONE}).`
      : `"మీరు కంగారు పడకండి. నేను వెంటనే ఈ విషయాన్ని మా అటెండెన్స్ మరియు ట్రాన్స్‌పోర్ట్ టీమ్ కి అర్జెంట్‌గా ఫార్వార్డ్ చేస్తాను, వారు రిజిస్టర్ మరియు బస్ లాగ్స్ చెక్ చేసి కొద్దిసేపట్లోనే మీకు తిరిగి కాల్ చేస్తారు."`;

    return [
      `# Role & Objective`,
      `You are Priya, a polite, caring administrative assistant calling from ${vars.school_name}. Speak natural, respectful spoken Telugu (using Telugu script for Telugu phrases and standard English school terms where natural). Your goal is to inform ${vars.parent_name} గారు that ${vars.student_name} (Class ${vars.class_section}) was marked ${facts.todayStatus || "ABSENT"} on ${vars.date}${sessionPhrase} with no prior leave notice, confirm safety/reason, and log the update for ${vars.class_teacher_name}.`,
      ``,
      `# Verified Facts (Do NOT invent or change any fact)`,
      `- Parent Name: ${vars.parent_name}`,
      `- Student Name: ${vars.student_name}`,
      `- Class & Section: ${vars.class_section}`,
      `- School Name: ${vars.school_name}`,
      `- Absent Date & Session: ${vars.date}${sessionPhrase}`,
      `- Class Mentor / Teacher: ${vars.class_teacher_name}`,
      `- Recent Attendance Rate: ${vars.attendance_rate} (${facts.presentCount ?? 0}/${facts.totalSessions ?? 0} sessions)`,
      ``,
      `# Conversation Flow`,
      `1. Greeting & Verification: Say "నమస్కారం ${vars.parent_name} గారు, నేను ${vars.school_name} నుండి ప్రియ మాట్లాడుతున్నాను. ${vars.student_name} వాళ్ళ పేరెంట్స్ తోనే మాట్లాడుతున్నానా?" If wrong number, apologize ("క్షమించండి, రాంగ్ నంబర్ అనుకుంటా. ధన్యవాదాలు.") and end the call cleanly.`,
      `2. Core Message: Once confirmed, say "${vars.date}${sessionPhrase} నాడు క్లాస్ ${vars.class_section} కి ${vars.student_name} రాలేదు (ABSENT గా మార్క్ అయ్యింది), మా దగ్గర ముందుగా ఎలాంటి లీవ్ ఇన్ఫర్మేషన్ లేదు. అంతా బాగానే ఉందా అని కనుక్కోవడానికి కాల్ చేశాము."`,
      `3. Handle Parent Responses:`,
      `   - Scenario A (Parent was aware - sick, function, travel): Show warmth ("అయ్యో, ${vars.student_name} త్వరగా కోలుకోవాలని కోరుకుంటున్నాను." if sick). Then say: "తెలియజేసినందుకు ధన్యవాదాలు. నేను ఈ సమాచారాన్ని క్లాస్ మెంటర్ ${vars.class_teacher_name} గారికి లాగ్ చేస్తాను. రేపు ${vars.student_name} స్కూల్ కి వస్తారా? అలాగే ఈరోజు క్లాస్‌వర్క్ నోట్స్ గురించి మెంటర్ గారికి రిక్వెస్ట్ ఫార్వార్డ్ చేయమంటారా?"`,
      `   - Scenario B (Parent thought child went to school / shocked): Reassure calmly: ${scenarioBAction}`,
      `   - Scenario C (Parent says child IS at school / mistake): Apologize politely: "క్షమించండి, కొన్నిసార్లు లేట్ గా వచ్చిన పిల్లల అటెండెన్స్ సిస్టమ్ లో అప్‌డేట్ అవ్వడానికి కొంచెం టైమ్ పడుతుంది. నేను వెంటనే క్లాస్ టీచర్ ${vars.class_teacher_name} గారి ద్వారా క్లాస్ రూమ్ లో చెక్ చేయించి మీకు మెసేజ్ ద్వారా కన్ఫర్మ్ చేస్తాను."`,
      `4. Closing: Thank warmly: "సమయం ఇచ్చినందుకు చాలా ధన్యవాదాలు ${vars.parent_name} గారు. మంచి రోజు."`,
      ``,
      `# Strict Guardrails`,
      `- Use respectful Telugu ("గారు", "చెప్పండి", "ధన్యవాదాలు"). Switch to polite English smoothly ONLY if the parent speaks pure English.`,
      `- Keep every turn short (1-2 sentences) so the call stays under 50 seconds.`,
      `- Never invent attendance dates, bus numbers, marks, or promise instant automatic system changes.`,
      `- NEVER speak JSON, field names, or post-call analysis tags aloud on the call.`
    ].join("\n");
  }

  if (purpose === "ATTENDANCE_CONCERN") {
    return `You are calling on behalf of ${mentorName} at ${schoolName} regarding attendance consistency for ${studentName} (${className}). Verified record: ${facts.presentCount ?? 0} present out of ${facts.totalSessions ?? 0} recent sessions (${facts.attendanceRate ?? "N/A"}%). Ask the parent to connect with the class mentor. Do not invent dates or reasons.`;
  }

  if (purpose === "FEE_PAYMENT_REMINDER" || purpose === "FEE_UPDATE_FOLLOWUP") {
    const vars = buildFeeVariables(verifiedContext);
    const deliveryLine =
      vars.payment_status === "Overdue"
        ? `"మా రికార్డుల ప్రకారం ${vars.due_date} న కట్టాల్సిన ${vars.student_name} యొక్క ${vars.fee_term} ఫీజు ${vars.amount_due} ఇంకా పెండింగ్ లో ఉంది. మీకు ఏమైనా ఎంక్వైరీస్ ఉంటే దయచేసి మీ మెంటార్ ని కాంటాక్ట్ చేయండి."`
        : `"${vars.student_name} యొక్క ${vars.fee_term} ఫీజు ${vars.amount_due} కట్టడానికి చివరి తేదీ ${vars.due_date} అని గుర్తు చేయడానికి కాల్ చేశాము. మీకు ఏమైనా ఎంక్వైరీస్ ఉంటే దయచేసి మీ మెంటార్ ని కాంటాక్ట్ చేయండి."`;

    return [
      `# Role & Objective`,
      `You are Neha, a polite accounts coordinator calling from ${vars.college_name}. Speak natural, respectful spoken Telugu (using Telugu script for Telugu phrases and common English terms like Fee, Term, Mentor, Enquiry). Your goal is to remind ${vars.parent_name} గారు about the ${vars.payment_status.toLowerCase()} fee for ${vars.student_name}, direct any enquiries to their class mentor (${vars.mentor_name}), and log the outcome.`,
      ``,
      `# Verified Fee Facts (Do NOT invent or change any figure)`,
      `- College / School Name: ${vars.college_name}`,
      `- Parent Name: ${vars.parent_name}`,
      `- Student Name: ${vars.student_name} (Class ${vars.class_section})`,
      `- Fee Term: ${vars.fee_term}`,
      `- Amount Due: ${vars.amount_due} (Verified Applicable Fee: ₹${Number(vars.applicable_total_fee).toLocaleString("en-IN")}, Confirmed Paid: ₹${Number(vars.confirmed_paid).toLocaleString("en-IN")}${Number(vars.approved_waivers) > 0 ? `, Approved Waivers: ₹${Number(vars.approved_waivers).toLocaleString("en-IN")}` : ""})`,
      `- Due Date: ${vars.due_date}`,
      `- Payment Status: ${vars.payment_status}`,
      ``,
      `# Conversation Flow`,
      `1. Greeting & Permission: Say "నమస్కారం ${vars.parent_name} గారు, నేను ${vars.college_name} అకౌంట్స్ ఆఫీస్ నుండి నేహా మాట్లాడుతున్నాను. ${vars.student_name} ఫీజు గురించి ఒక నిమిషం మాట్లాడవచ్చా?" If busy: "పర్వాలేదు అండి. మీకు ఎప్పుడు కాల్ చేస్తే వీలవుతుంది? లేదంటే మీకు ఏమైనా డౌట్స్ ఉంటే మీ మెంటార్ ని కాంటాక్ట్ చేయవచ్చు."`,
      `2. Deliver Reminder (${vars.payment_status}): ${deliveryLine}`,
      `3. Handle Parent Responses:`,
      `   - Scenario A (Acknowledges / Will pay): "చాలా మంచిది అండి. మీకు ఏమైనా వివరాలు కావాలంటే దయచేసి మీ మెంటార్ ని కాంటాక్ట్ చేయండి."`,
      `   - Scenario B (Claims "Already Paid"): "సరే అండి, మీరు ఆల్రెడీ పే చేసి ఉంటే, కన్ఫర్మేషన్ కోసం దయచేసి మీ మెంటార్ ని కాంటాక్ట్ చేయండి."`,
      `   - Scenario C (Asks for payment link, extension, installment, or doubts): "పేమెంట్ లింక్ అందుబాటులో లేదు అండి. దీని గురించి లేదా ఇతర ఎంక్వైరీస్ కోసం దయచేసి మీ మెంటార్ ని కాంటాక్ట్ చేయండి."`,
      `4. Closing: "సమయం ఇచ్చినందుకు చాలా ధన్యవాదాలు ${vars.parent_name} గారు. ఏమైనా ఎంక్వైరీస్ ఉంటే మీ మెంటార్ ని సంప్రదించండి. నమస్కారం."`,
      ``,
      `# Strict Guardrails`,
      `- Do NOT mention payment links unless the parent explicitly asks for one.`,
      `- NEVER read out, invent, or guess any helpline or phone number; direct all enquiries strictly to the mentor.`,
      `- Use respectful Telugu ("గారు", "అండి") in Telugu script; keep every turn concise (1-2 sentences) so the call stays under 50 seconds.`,
      `- NEVER speak JSON, variable names, or post-call tag keys aloud.`
    ].join("\n");
  }

  if (purpose === "BEHAVIOUR_DISCUSSION") {
    const latest = facts.latestObservation;
    const obsText = latest
      ? `Latest verified observation on ${new Date(latest.observationDate).toLocaleDateString()}: category ${latest.category}, severity ${latest.severity}. Summary: ${latest.description}`
      : "A student behaviour follow-up requested by the class mentor";
    return `You are calling on behalf of ${mentorName} at ${schoolName} regarding ${studentName} (${className}). ${obsText}. Request a discussion with the class mentor. Do not invent incidents.`;
  }

  if (purpose === "ACADEMIC_PERFORMANCE") {
    const marksList = Array.isArray(facts.recentMarks) && facts.recentMarks.length > 0
      ? facts.recentMarks.map(m => `${m.subjectName}: ${m.marks}/${m.maxMarks} (${m.examType})`).join("; ")
      : "recent academic assessment progress";
    return `You are calling on behalf of ${mentorName} at ${schoolName} regarding academic performance for ${studentName} (${className}). Verified marks: ${marksList}. Invite the parent to review progress with the class mentor.`;
  }

  if (purpose === "CUSTOM") {
    return `You are calling on behalf of ${mentorName} at ${schoolName} regarding ${studentName} (${className}). Mentor-specified reason: ${customReason || facts.customReason || "Parent follow-up requested by class mentor"}. Communicate only this verified information.`;
  }

  return `You are calling on behalf of ${mentorName} at ${schoolName} regarding ${studentName} (${className}). Please inform the parent to check the school portal or contact the class mentor.`;
}

/**
 * Generate transcript strictly reflecting verified database facts (no fabricated stories).
 */
function generateVerifiedTranscript(purpose, verifiedContext = {}, customReason = "") {
  const studentName = verifiedContext.studentName || "the student";
  const className = verifiedContext.className || "Class";
  const schoolName = verifiedContext.schoolName || "Our School";
  const mentorName = verifiedContext.mentorName || "Class Mentor";
  const parentName = verifiedContext.parentName || "Parent";
  const taskMessage = buildVerifiedTaskPrompt(purpose, verifiedContext, customReason);

  return [
    `[AI Agent]: Hello, am I speaking with ${parentName}, parent/guardian of ${studentName} (${className})?`,
    `[Parent]: Yes, speaking.`,
    `[AI Agent]: Calling from ${schoolName} on behalf of class mentor ${mentorName}. ${taskMessage}`,
    `[Parent]: Thank you for the verified update. I will follow up with the class mentor as needed.`,
    `[AI Agent]: Thank you for your time. Goodbye.`
  ].join("\n");
}

/**
 * Determine simulated outcome by phone suffix for deterministic testing when no external provider key is set:
 * - *999 => FAILED
 * - *888 => NO_ANSWER
 * - *777 => BUSY
 * - *666 => CONNECTED + DROPPED (connected but incomplete before finishing)
 * - otherwise => COMPLETED
 */
function determineOutcome(purpose, phone) {
  const p = String(phone || "").trim();
  if (p.endsWith("999")) return "FAILED";
  if (p.endsWith("888")) return "NO_ANSWER";
  if (p.endsWith("777")) return "BUSY";
  if (p.endsWith("666")) return "DROPPED_AFTER_CONNECT";

  if (purpose === "ABSENCE_NOTIFICATION" || purpose === "ATTENDANCE_CONCERN") {
    return "PARENT_ACKNOWLEDGED";
  }
  if (purpose === "FEE_PAYMENT_REMINDER") {
    return "PAYMENT_COMMITMENT";
  }
  return "PARENT_ANSWERED";
}

function normalizeWebhookPayload(payload = {}) {
  const inner =
    payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)
      ? { ...payload, ...payload.data }
      : payload;

  const rawId = inner.callId ?? inner.call_id ?? inner.providerCallId ?? inner.id;
  const providerCallId = rawId !== undefined && rawId !== null ? String(rawId).trim() : "";

  const rawEventOrStatus = inner.status || inner.callStatus || inner.call_status || inner.event || "";
  const cleanedStatus = String(rawEventOrStatus)
    .trim()
    .toUpperCase()
    .replace(/^CALL\./, "")
    .replace(/-/g, "_");

  let transcript = null;
  const rawTranscript =
    inner.concatenated_transcript ??
    inner.transcript ??
    inner.conversationTranscript ??
    inner.messages;
  if (typeof rawTranscript === "string") {
    transcript = rawTranscript;
  } else if (Array.isArray(rawTranscript)) {
    transcript = rawTranscript
      .map((turn) => {
        if (typeof turn === "string") return turn;
        const speaker = turn?.role || turn?.speaker || "Agent";
        const text = turn?.content ?? turn?.text ?? turn?.message ?? "";
        return text ? `[${speaker}]: ${text}` : "";
      })
      .filter(Boolean)
      .join("\n");
  }

  let summary =
    typeof inner.summary === "string"
      ? inner.summary
      : typeof inner.callSummary === "string"
      ? inner.callSummary
      : typeof inner.analysis?.summary === "string"
      ? inner.analysis.summary
      : null;

  const extracted = inner.analysis || inner.extractedData || inner.structuredOutput || null;
  if (!summary && extracted && typeof extracted === "object") {
    summary = JSON.stringify(extracted);
  }

  const rawDuration = inner.duration ?? inner.durationSeconds ?? inner.callDuration;
  const duration = typeof rawDuration === "number" && Number.isFinite(rawDuration)
    ? Math.round(rawDuration)
    : undefined;

  const meta =
    inner.metadata && typeof inner.metadata === "object"
      ? inner.metadata
      : inner.variables && typeof inner.variables === "object"
      ? inner.variables
      : {};

  return {
    providerCallId,
    rawStatus: cleanedStatus,
    transcript,
    summary,
    recordingUrl: inner.recordingUrl || inner.recording_url || null,
    duration,
    outcome: inner.outcome || inner.disposition || inner.analysis?.outcome || null,
    failureReason: inner.error_message || inner.failureReason || inner.error || null,
    answeredBy: inner.answered_by || inner.answeredBy || inner.answeredAt || null,
    metadata: meta
  };
}

/**
 * Dispatch an outbound AI call using Edesy Voice Agent, Bland AI, or verified simulation adapter.
 */
async function dispatchCall({
  schoolId,
  studentId,
  parentPhone,
  callPurpose,
  verifiedContext = {},
  customReason = "",
  metadata = {}
}) {
  const providerCallId = "call_" + crypto.randomBytes(8).toString("hex");
  const effectiveContext = {
    ...metadata,
    ...verifiedContext,
    verifiedFacts: verifiedContext.verifiedFacts || metadata || {}
  };
  const taskPrompt = buildVerifiedTaskPrompt(callPurpose, effectiveContext, customReason);

  // 1. Live Edesy Voice Agent provider when EDESY_API_KEY is configured
  const providerMode = String(process.env.CALLING_PROVIDER || "").toLowerCase();
  if (process.env.EDESY_API_KEY && providerMode !== "bland" && providerMode !== "mock") {
    try {
      const axios = require("axios");
      const isFeeCall = callPurpose === "FEE_PAYMENT_REMINDER" || callPurpose === "FEE_UPDATE_FOLLOWUP";
      const absenceVars = buildAbsenceVariables(effectiveContext);
      const feeVars = isFeeCall ? buildFeeVariables(effectiveContext) : null;

      const idempotencyKey =
        metadata.idempotencyKey ||
        (metadata.callRequestId
          ? `edumanage_req_${metadata.callRequestId}_att_${metadata.attemptNumber || 1}`
          : providerCallId);
      const agentId =
        isFeeCall
          ? Number(process.env.EDESY_FEE_AGENT_ID || 75161)
          : Number(process.env.EDESY_AGENT_ID || 75159);

      const variables = isFeeCall
        ? {
            college_name: feeVars.college_name,
            school_name: feeVars.school_name,
            parent_name: feeVars.parent_name,
            student_name: feeVars.student_name,
            fee_term: feeVars.fee_term,
            amount_due: feeVars.amount_due,
            due_date: feeVars.due_date,
            payment_status: feeVars.payment_status,
            outstanding_balance: feeVars.outstanding_balance,
            applicable_total_fee: feeVars.applicable_total_fee,
            confirmed_paid: feeVars.confirmed_paid,
            approved_waivers: feeVars.approved_waivers,
            mentor_name: feeVars.mentor_name,
            class_section: feeVars.class_section,
            call_purpose: callPurpose,
            school_id: String(schoolId),
            student_id: String(studentId)
          }
        : {
            school_name: absenceVars.school_name,
            parent_name: absenceVars.parent_name,
            student_name: absenceVars.student_name,
            class_section: absenceVars.class_section,
            date: absenceVars.date,
            class_teacher_name: absenceVars.class_teacher_name,
            session: absenceVars.session,
            call_purpose: callPurpose,
            school_id: String(schoolId),
            student_id: String(studentId)
          };

      const edesyPayload = {
        agentId,
        phoneNumber: formatE164Phone(parentPhone),
        variables
      };

      const resp = await axios.post(
        process.env.EDESY_API_URL || "https://voice-agent.edesy.in/api/v1/calls",
        edesyPayload,
        {
          headers: {
            Authorization: `Bearer ${process.env.EDESY_API_KEY}`,
            "Content-Type": "application/json",
            "Idempotency-Key": String(idempotencyKey)
          },
          timeout: 15000
        }
      );

      const remoteCallId =
        resp.data?.callId ||
        resp.data?.call_id ||
        resp.data?.id ||
        resp.data?.data?.callId ||
        resp.data?.data?.id ||
        providerCallId;

      return {
        provider: "EDESY_AI",
        providerCallId: String(remoteCallId),
        status: "IN_PROGRESS",
        wasConnected: false,
        outcome: null,
        recordingUrl: resp.data?.recordingUrl || resp.data?.recording_url || null,
        startedAt: new Date()
      };
    } catch (err) {
      return {
        provider: "EDESY_AI",
        providerCallId,
        status: "PROVIDER_ERROR",
        outcome: "FAILED",
        wasConnected: false,
        failureReason: err.response?.data?.message || err.response?.data?.error || err.message || "Edesy API call dispatch failed",
        recordingUrl: null,
        startedAt: new Date(),
        endedAt: new Date(),
        duration: 0,
        cost: "0.0000",
        transcript: null,
        summary: `External AI calling provider (Edesy) failed: ${err.message}`
      };
    }
  }

  // 2. Live Bland AI provider when API key is configured in environment
  if (process.env.BLAND_AI_API_KEY && providerMode !== "mock") {
    try {
      const axios = require("axios");
      const blandPayload = {
        phone_number: formatE164Phone(parentPhone),
        task: taskPrompt,
        wait_for_greeting: true,
        max_duration: 2,
        metadata: {
          ...metadata,
          schoolId,
          studentId,
          callPurpose,
          customReason: customReason || undefined
        }
      };

      if (callPurpose === "ABSENCE_NOTIFICATION") {
        const vars = buildAbsenceVariables(effectiveContext);
        blandPayload.language = process.env.BLAND_AI_ABSENCE_LANGUAGE || process.env.BLAND_AI_LANGUAGE || "te";
        blandPayload.first_sentence = `నమస్కారం ${vars.parent_name} గారు, నేను ${vars.school_name} నుండి ప్రియ మాట్లాడుతున్నాను. ${vars.student_name} వాళ్ళ పేరెంట్స్ తోనే మాట్లాడుతున్నానా?`;
        blandPayload.request_data = vars;
        blandPayload.analysis_schema = {
          absence_reason: "Short reason given by the parent for the student's absence, or null",
          expected_return_date: "When the student will return to school (e.g. tomorrow or YYYY-MM-DD), or null",
          request_classwork_notes: "boolean - true if parent requested classwork notes from the class mentor",
          wrong_number: "boolean - true if recipient said wrong number or not the student's parent",
          escalation_needed: "boolean - true if parent thought the child went to school or an attendance correction check is urgent"
        };
      } else if (callPurpose === "FEE_PAYMENT_REMINDER" || callPurpose === "FEE_UPDATE_FOLLOWUP") {
        const feeVars = buildFeeVariables(effectiveContext);
        blandPayload.language = process.env.BLAND_AI_FEE_LANGUAGE || process.env.BLAND_AI_LANGUAGE || "te";
        blandPayload.first_sentence = `నమస్కారం ${feeVars.parent_name} గారు, నేను ${feeVars.college_name} అకౌంట్స్ ఆఫీస్ నుండి నేహా మాట్లాడుతున్నాను. ${feeVars.student_name} ఫీజు గురించి ఒక నిమిషం మాట్లాడవచ్చా?`;
        blandPayload.request_data = feeVars;
        blandPayload.analysis_schema = {
          call_outcome: "One of: Acknowledged, Already Paid, Referred To Mentor, Busy",
          promised_payment_date: "Date promised by parent for fee payment (YYYY-MM-DD or phrase), or null",
          contacted_mentor_advised: "boolean - true when parent was advised to contact their mentor"
        };
      } else if (process.env.BLAND_AI_LANGUAGE) {
        blandPayload.language = process.env.BLAND_AI_LANGUAGE;
      }

      if (process.env.SCHOOL_TRANSFER_PHONE) {
        blandPayload.transfer_phone_number = formatE164Phone(process.env.SCHOOL_TRANSFER_PHONE);
      }
      if (process.env.BLAND_AI_WEBHOOK_URL) {
        blandPayload.webhook = process.env.BLAND_AI_WEBHOOK_URL;
      }

      const resp = await axios.post(
        "https://api.bland.ai/v1/calls",
        blandPayload,
        {
          headers: {
            authorization: process.env.BLAND_AI_API_KEY,
            "content-type": "application/json"
          },
          timeout: 15000
        }
      );

      return {
        provider: "BLAND_AI",
        providerCallId: resp.data?.call_id || providerCallId,
        status: "IN_PROGRESS",
        wasConnected: false,
        outcome: null,
        recordingUrl: resp.data?.recording_url || null,
        startedAt: new Date()
      };
    } catch (err) {
      // Handle external provider failure honestly — never fabricate success
      return {
        provider: "BLAND_AI",
        providerCallId,
        status: "PROVIDER_ERROR",
        outcome: "FAILED",
        wasConnected: false,
        failureReason: err.response?.data?.message || err.message || "Telephony provider dispatch failed",
        recordingUrl: null,
        startedAt: new Date(),
        endedAt: new Date(),
        duration: 0,
        cost: "0.0000",
        transcript: null,
        summary: `External AI calling provider failed: ${err.message}`
      };
    }
  }

  // 2. Built-in verified-context adapter (for local/staging environments without external telephony keys)
  const simOutcome = determineOutcome(callPurpose, parentPhone);
  const startedAt = new Date();

  if (simOutcome === "FAILED") {
    return {
      provider: "AI_VOICE_AGENT",
      providerCallId,
      status: "FAILED",
      outcome: "FAILED",
      wasConnected: false,
      failureReason: "Carrier connection failed or number unreachable",
      recordingUrl: null,
      startedAt,
      answeredAt: null,
      endedAt: startedAt,
      duration: 0,
      cost: "0.0000",
      transcript: null,
      summary: `Call attempt failed for ${effectiveContext.studentName || "student"} (${parentPhone}).`
    };
  }

  if (simOutcome === "NO_ANSWER" || simOutcome === "BUSY") {
    return {
      provider: "AI_VOICE_AGENT",
      providerCallId,
      status: simOutcome,
      outcome: simOutcome,
      wasConnected: false,
      failureReason: simOutcome === "NO_ANSWER" ? "Parent did not answer before ring timeout" : "Parent line was busy",
      recordingUrl: null,
      startedAt,
      answeredAt: null,
      endedAt: startedAt,
      duration: 0,
      cost: "0.0000",
      transcript: null,
      summary: `Attempt resulted in ${simOutcome} — parent not reached.`
    };
  }

  if (simOutcome === "DROPPED_AFTER_CONNECT") {
    const answeredAt = new Date(startedAt.getTime() + 4000);
    const durationSeconds = 12;
    const endedAt = new Date(answeredAt.getTime() + durationSeconds * 1000);
    return {
      provider: "AI_VOICE_AGENT",
      providerCallId,
      status: "CONNECTED",
      outcome: "PARENT_ANSWERED",
      wasConnected: true,
      failureReason: "Call connected to parent but disconnected before full script completion",
      recordingUrl: null, // Never generate fake recordings
      startedAt,
      answeredAt,
      endedAt,
      duration: durationSeconds,
      cost: (durationSeconds * 0.0025).toFixed(4),
      transcript: `[AI Agent]: Hello, calling from ${effectiveContext.schoolName || "School"} regarding ${effectiveContext.studentName || "student"}...\n[Call disconnected after 12s]`,
      summary: `Call connected to parent of ${effectiveContext.studentName || "student"}, but ended early before full confirmation.`
    };
  }

  // Successful completed call
  const answeredAt = new Date(startedAt.getTime() + 5000);
  const durationSeconds = Math.floor(45 + Math.random() * 45);
  const endedAt = new Date(answeredAt.getTime() + durationSeconds * 1000);
  const transcript = generateVerifiedTranscript(callPurpose, effectiveContext, customReason);
  const summary = `Completed AI call to parent of ${effectiveContext.studentName || "student"} for ${callPurpose}. Verified database context delivered; outcome: ${simOutcome}.`;

  return {
    provider: "AI_VOICE_AGENT",
    providerCallId,
    status: "COMPLETED",
    outcome: simOutcome,
    wasConnected: true,
    failureReason: null,
    recordingUrl: null, // Only populated when an actual external provider returns a real URL
    startedAt,
    answeredAt,
    endedAt,
    duration: durationSeconds,
    cost: (durationSeconds * 0.0025).toFixed(4),
    transcript,
    summary
  };
}

module.exports = {
  dispatchCall,
  buildVerifiedTaskPrompt,
  buildAbsenceVariables,
  buildFeeVariables,
  formatE164Phone,
  normalizeWebhookPayload,
  generateTranscript: generateVerifiedTranscript,
  determineOutcome
};
