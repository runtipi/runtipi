import { createGuardrails } from '@otplib/core';
import { Authenticator } from '@otplib/v12-adapter';

// Existing enrollments used ten-byte secrets; new secrets use the adapter's stronger default.
// window: 1 accepts codes from the previous and next 30s timestep (RFC 6238 §5.2), so codes
// remain valid briefly after rollover — e.g. while an authenticator app still displays them
// or an auto-typing tool submits them (grace period).
export const TotpAuthenticator: Authenticator = new Authenticator({
  guardrails: createGuardrails({ MIN_SECRET_BYTES: 10 }),
  window: 1,
});
