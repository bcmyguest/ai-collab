// Labels for the Harness² lesson library sheet: each comes from a stored field, none invented.

/** "When the tests fail" from a stored cue, or "Any session" for a lesson stored before cues existed. */
export function cueLabel(lesson) {
  const cue = typeof lesson?.cue === "string" ? lesson.cue.trim().replace(/^when\s+/i, "") : "";
  // "Full test suite fails" reads "When full test suite fails"; an acronym such as "CI fails" keeps its case.
  const lowered = /^[A-Z][a-z]/.test(cue) ? cue[0].toLowerCase() + cue.slice(1) : cue;
  return cue ? "When " + lowered : "Any session";
}

/** How many sessions showed the lesson: an absent count is the one session it was learned from. */
export function seenLabel(lesson) {
  const seen = Number.isSafeInteger(lesson?.seen) && lesson.seen > 1 ? lesson.seen : 1;
  return seen === 1 ? "Seen in 1 session" : "Seen in " + seen + " sessions";
}

/** The newest time a session showed the lesson, in ms. */
export function lastSeen(lesson) {
  return Number.isFinite(lesson?.lastAt) ? lesson.lastAt : Number.isFinite(lesson?.at) ? lesson.at : 0;
}

/** Each harness's lessons and the library's total, for the sheet's summary line. */
export function librarySummary(harnesses = []) {
  const total = harnesses.reduce((sum, h) => sum + (h.lessons?.length || 0), 0);
  const proposed = harnesses.reduce((sum, h) => sum + (h.lessons || []).filter((l) => l.promoted).length, 0);
  return { total, proposed };
}
