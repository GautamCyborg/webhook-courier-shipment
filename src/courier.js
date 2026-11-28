// Thin client for the courier API. The important property: before any create
// we can look up shipments by reference, which is how we recover from
// "created but timed out" without duplicating.
export function makeCourierClient({ baseUrl, timeoutMs }) {
  async function request(path, { method = 'GET', body } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(baseUrl + path, {
        method,
        signal: ctrl.signal,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const retryAfter = res.headers.get('retry-after');
      let json = null;
      try { json = await res.json(); } catch { /* empty body is fine */ }
      return { status: res.status, json, retryAfterMs: retryAfter ? Number(retryAfter) * 1000 : null };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    // Returns { created, shipmentId, alreadyExisted }
    async createShipment({ reference, address, items }) {
      // Pre-check first: a previous attempt may have succeeded server-side but
      // timed out on the wire. The courier is not idempotent, so this check is
      // the only thing standing between us and a duplicate shipment.
      const found = await this.findByReference(reference);
      if (found.length > 0) {
        return { created: false, alreadyExisted: true, shipmentId: found[0].shipmentId };
      }
      const res = await request('/shipments', { method: 'POST', body: { reference, address, items } });
      if (res.status === 201) {
        return { created: true, alreadyExisted: false, shipmentId: res.json.shipmentId };
      }
      const err = new Error(`courier responded ${res.status}`);
      err.status = res.status;
      err.retryAfterMs = res.retryAfterMs;
      throw err;
    },

    async findByReference(reference) {
      const res = await request(`/shipments?reference=${encodeURIComponent(reference)}`);
      if (res.status !== 200) {
        const err = new Error(`courier lookup responded ${res.status}`);
        err.status = res.status;
        err.retryAfterMs = res.retryAfterMs;
        throw err;
      }
      return res.json?.shipments ?? [];
    },
  };
}
