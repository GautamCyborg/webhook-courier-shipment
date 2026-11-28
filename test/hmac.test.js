import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign, verify } from '../src/hmac.js';

test('accepts a correctly signed body', () => {
  const body = Buffer.from('{"order_id":"ord_1"}');
  const header = sign(body, 's3cret');
  assert.equal(verify(body, 's3cret', header), true);
});

test('rejects wrong secret, tampered body, missing header, garbage base64', () => {
  const body = Buffer.from('{"order_id":"ord_1"}');
  const header = sign(body, 's3cret');
  assert.equal(verify(body, 'other', header), false);
  assert.equal(verify(Buffer.from('{"order_id":"ord_2"}'), 's3cret', header), false);
  assert.equal(verify(body, 's3cret', undefined), false);
  assert.equal(verify(body, 's3cret', '!!!not-base64!!!'), false);
});
