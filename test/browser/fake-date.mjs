// TICKMARK_FAKE_DAYS=<n>: move the clock n whole days (keeps the time of day), to run date-dependent
// checks as if on another weekday. lib.mjs loads this into the spec process and the server, and the
// same code into each page (FAKE_DATE_JS).
export const FAKE_DATE_JS = (days) => `(() => { const shift = ${Number(days) || 0} * 86400000, Real = Date;
  class FakeDate extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); } static now() { return Real.now() + shift; } }
  globalThis.Date = FakeDate; })();`;
if (process.env.TICKMARK_FAKE_DAYS) (0, eval)(FAKE_DATE_JS(process.env.TICKMARK_FAKE_DAYS));
