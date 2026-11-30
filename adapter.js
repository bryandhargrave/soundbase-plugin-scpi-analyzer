// Any networked spectrum analyzer that speaks SCPI, as a live-scan device in SoundBase. The user types its
// address; *IDN? picks a profile (driver/profiles.js) that says how that family sets its range, sweeps and
// reports its trace.

import { ScpiClient, parseTrace } from './driver/scpi-client.js';
import { parseIdn, pickProfile } from './driver/profiles.js';

export const PRODUCT = 'plugin:scpi-analyzer/scpi-analyzer';
export const DEFAULT_PORT = 5025;
const PROBE_CACHE_MS = 15_000;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** "10.0.0.5, 10.0.0.6:5555" -> [{host, port}] */
export function parseAddresses(raw) {
  return String(raw ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((entry) => {
    const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(entry);
    return { host: m[1], port: Number(m[2]) || DEFAULT_PORT };
  });
}

const probes = new Map();   // "host:port" -> { at, identity|null }

/** Connect, ask *IDN?, close. Quiet and never throws: an address with nothing on it is a normal result. */
export async function probe({ host, port }) {
  const key = `${host}:${port}`;
  const hit = probes.get(key);
  if (hit && Date.now() - hit.at < PROBE_CACHE_MS) return hit.identity;
  const c = new ScpiClient({ host, port });
  let identity = null;
  try {
    await c.connect();
    identity = parseIdn(await c.query('*IDN?', 2_000));
    if (!identity.manufacturer) identity = null;
  } catch { identity = null; } finally { c.close(); }
  probes.set(key, { at: Date.now(), identity });
  return identity;
}

/** The analyzers at the addresses in the plugin settings. Probes are cached, so asking every second is cheap. */
export async function discoverDevices(pluginConfig = {}) {
  const found = await Promise.all(parseAddresses(pluginConfig.addresses).map(async ({ host, port }) => {
    const idn = await probe({ host, port });
    if (!idn) return null;
    return {
      id: `scpi:${host}:${port}`,
      name: `${idn.manufacturer} ${idn.model} (${host})`,
      product: PRODUCT,
      transport: { kind: 'network', host, port },
    };
  }));
  return found.filter(Boolean);
}

export function createSpectrumAnalyzerAdapter(device) {
  return new ScpiAnalyzerAdapter(device);
}

class ScpiAnalyzerAdapter {
  constructor(device) {
    Object.assign(this, addressOf(device));
    this.forced = device.config?.profile;
    this.client = null;
    this.profile = null;
    this.effective = null;
    this.sweeping = false;
    this.onFatal = null;
    this.onWarnings = null;
  }

  async open() {
    this.client = new ScpiClient({ host: this.host, port: this.port });
    this.client.onFatal = (err) => this.onFatal?.(err);
    await this.client.connect();
    this.idn = parseIdn(await this.client.query('*IDN?'));
    this.profile = pickProfile(this.idn, this.forced);
    for (const cmd of this.profile.setup) this.client.send(cmd);
    if (this.profile.setupWaitMs) await new Promise((r) => setTimeout(r, this.profile.setupWaitMs));   // e.g. a mode switch
    if (this.profile.opc !== false) await this.client.query('*OPC?', 15_000);                     // setup done
    this.range = this.profile.range(this.idn.model);
    if (this.profile.limits) {                       // the instrument's own range, where it can say
      const lo = Number(await this.client.query(this.profile.limits.min).catch(() => NaN));
      const hi = Number(await this.client.query(this.profile.limits.max).catch(() => NaN));
      if (lo >= 0 && hi > lo) this.range = { minFrequencyHz: lo, maxFrequencyHz: hi };
    }
    this.onWarnings?.(this.profile.tested ? [] : [{
      id: 'untested-profile', severity: 'info',
      message: `Using the ${this.profile.label} commands, which haven't been tried on a real ${this.idn.manufacturer} ${this.idn.model}. ` +
        'If the trace looks wrong, compare it with the instrument\'s own screen.',
    }]);
    return {
      capabilities: { ...this.range },
      identity: { manufacturer: this.idn.manufacturer, model: this.idn.model, firmware: this.idn.firmware },
    };
  }

  /** Clamp, apply, then report what the instrument says it settled on. */
  async applyConfig(cfg = {}) {
    const p = this.profile, prev = this.effective ?? {};
    const clamp = (v) => Math.min(this.range.maxFrequencyHz, Math.max(this.range.minFrequencyHz, v));
    let start = clamp(isNum(cfg.startHz) ? cfg.startHz : (prev.startHz ?? 470e6));
    let stop = clamp(isNum(cfg.stopHz) ? cfg.stopHz : (prev.stopHz ?? 616e6));
    if (stop <= start) stop = Math.min(this.range.maxFrequencyHz, start + 1e6);
    if (stop <= start) start = stop - 1e6;
    this.client.send(p.setStart(start));
    this.client.send(p.setStop(stop));

    let pointCount;
    if (p.points.set) {
      let want = isNum(cfg.pointCount) ? cfg.pointCount
        : isNum(cfg.stepHz) && cfg.stepHz > 0 ? Math.floor((stop - start) / cfg.stepHz) + 1 : (prev.pointCount ?? 1001);
      want = Math.min(p.points.max, Math.max(p.points.min, Math.round(want)));
      this.client.send(p.points.set(want));
      pointCount = Number(await this.client.query(p.points.query));
    } else if (p.points.fixed) {
      pointCount = p.points.fixed;
    }
    const effective = {
      startHz: Number(await this.client.query(p.queryStart)),
      stopHz: Number(await this.client.query(p.queryStop)),
      pointCount,
    };
    if (p.sweepTime) {
      const t = Number(await this.client.query(p.sweepTime.query).catch(() => NaN));
      if (t > 0) effective.resolved = { sweepTimeMs: Math.round(p.sweepTime.unit === 's' ? t * 1000 : t) };
    }
    if (!effective.pointCount) effective.pointCount = (await this.#read(effective)).length;   // learn it from a trace
    if (!effective.pointCount) throw new Error(`${this.idn.model} returned an empty trace`);
    this.effective = effective;
    return effective;
  }

  async #read(eff = this.effective) {
    const p = this.profile;
    const wait = 5 * (eff?.resolved?.sweepTimeMs ?? 4_000) + 5_000;
    if (p.sweep === 'single') await this.client.query(p.sweepCmd, wait);
    else await new Promise((r) => setTimeout(r, Math.min(2_000, eff?.resolved?.sweepTimeMs ?? 500)));
    return parseTrace(await this.client.ask(p.trace.query, wait), p.trace.format);
  }

  async startSweep(onTrace) {
    if (this.sweeping) return;
    this.sweeping = true;
    (async () => {
      let off = false;
      while (this.sweeping) {
        try {
          const dbm = await this.#read();
          if (!this.sweeping) return;
          if (dbm.length === this.effective.pointCount && dbm.every(Number.isFinite)) {
            if (off) { off = false; this.onWarnings?.([]); }
            onTrace(dbm);
          } else if (!off) {
            off = true;
            this.onWarnings?.([{ id: 'trace-shape', severity: 'warning',
              message: `${this.idn.model} sent ${dbm.length} points where ${this.effective.pointCount} were expected; those sweeps are skipped. Re-apply the range to resync.` }]);
          }
        } catch (err) {
          if (this.sweeping) this.onFatal?.(err);
          return;
        }
      }
    })();
  }

  async stopSweep() { this.sweeping = false; }

  async close() {
    this.sweeping = false;
    this.client?.close();
    this.client = null;
  }
}

function addressOf(device) {
  const c = device.config ?? {};
  if (c.host) {
    const [{ host, port }] = parseAddresses(c.host);
    return { host, port: /:\d+$/.test(c.host) ? port : Number(c.port) || port };   // a port typed with the address wins
  }
  const m = /^scpi:(.+):(\d+)$/.exec(device.id ?? '');
  if (m) return { host: m[1], port: Number(m[2]) };
  throw new Error(`device ${device.id} has no address: set the analyzer's address in its settings`);
}
