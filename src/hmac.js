import crypto from 'node:crypto';

// X-Shop-Hmac-Sha256 carries base64(HMAC-SHA256(secret, rawBody)).
// Verification must run on the exact raw bytes, before any JSON parsing.
export function sign(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
}

export function verify(rawBody, secret, headerValue) {
  if (!headerValue) return false;
  const expected = Buffer.from(sign(rawBody, secret), 'base64');
  let given;
  try {
    given = Buffer.from(headerValue, 'base64');
  } catch {
    return false;
  }
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
