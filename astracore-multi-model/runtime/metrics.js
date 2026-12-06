/**
 * Metrics V4 — Prometheus-compatible in-memory counters + histograms.
 * Export via /metrics endpoint (text/plain Prometheus format).
 * No external dependency; swap for prom-client or OTel when needed.
 */

const counters = new Map();
const histograms = new Map(); // name -> { buckets: Map, sum, count }

function key(name, labels = {}) {
  const parts = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}="${v}"`);
  return parts.length ? `${name}{${parts.join(",")}}` : name;
}

export function increment(name, labels = {}, value = 1) {
  const k = key(name, labels);
  counters.set(k, (counters.get(k) || 0) + value);
}

export function observe(name, value, labels = {}) {
  const k = key(name, labels);
  let h = histograms.get(k);
  if (!h) { h = { buckets: new Map(), sum: 0, count: 0 }; histograms.set(k, h); }
  h.sum += value;
  h.count += 1;
  for (const bound of [10, 50, 100, 500, 1000, 5000, 10000, 30000, 60000, 120000]) {
    if (value <= bound) h.buckets.set(bound, (h.buckets.get(bound) || 0) + 1);
  }
}

export function renderPrometheus() {
  const lines = [];
  for (const [k, v] of counters) {
    const name = k.split("{")[0];
    lines.push(`# TYPE ${name} counter`);
    lines.push(`${k} ${v}`);
  }
  for (const [k, h] of histograms) {
    const name = k.split("{")[0];
    lines.push(`# TYPE ${name} histogram`);
    let cum = 0;
    for (const [bound, count] of [...h.buckets.entries()].sort((a, b) => a[0] - b[0])) {
      cum += count;
      lines.push(`${name}_bucket{le="${bound}"} ${cum}`);
    }
    lines.push(`${name}_bucket{le="+Inf"} ${h.count}`);
    lines.push(`${name}_sum ${h.sum}`);
    lines.push(`${name}_count ${h.count}`);
  }
  return lines.join("\n") + "\n";
}

export function snapshot() {
  return {
    counters: Object.fromEntries(counters),
    histograms: Object.fromEntries([...histograms.entries()].map(([k, h]) => [k, { sum: h.sum, count: h.count, buckets: Object.fromEntries(h.buckets) }]))
  };
}
