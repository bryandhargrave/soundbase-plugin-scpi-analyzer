// Each family's fake (driver/fake-instrument.js) through the adapter, then the whole plugin under SoundBase's real
// plugin shell. Nothing needs to be plugged in.

import test from 'node:test';
import assert from 'node:assert/strict';
import { runPlugin, SoundBasePlugin } from '@soundbase/plugin-shell';
import { startFakeInstrument } from '../driver/fake-instrument.js';
import { parseTrace } from '../driver/scpi-client.js';
import { PRODUCT, createSpectrumAnalyzerAdapter, discoverDevices, parseAddresses } from '../adapter.js';

async function sweepOnce(kind, cfg = { startHz: 470e6, stopHz: 616e6, pointCount: 401 }) {
  const inst = await startFakeInstrument(kind);
  const a = createSpectrumAnalyzerAdapter({ id: `scpi:127.0.0.1:${inst.port}` });
  const warnings = [];
  a.onWarnings = (w) => warnings.push(...w);
  try {
    const opened = await a.open();
    const eff = await a.applyConfig(cfg);
    const trace = await new Promise((resolve, reject) => {
      a.onFatal = reject;
      a.startSweep((dbm) => { a.stopSweep(); resolve(dbm); });
    });
    return { opened, eff, trace, warnings, inst };
  } finally { await a.close(); await inst.close(); }
}

const carrierAt = (t) => t.indexOf(Math.max(...t)) / t.length;

for (const [kind, profile, points] of [
  ['networksa', 'networksa', 401],
  ['rigol-dsa', 'rigol-dsa800', 401],
  ['siglent', 'siglent-ssa3000x', 751],
  ['owon', 'owon-xsa', 601],
  ['standard', 'standard', 401],
  ['fieldfox', 'keysight-fieldfox', 401],
  ['anritsu', 'anritsu-ms2090a', 401],
]) {
  test(`${kind}: picked as ${profile}, ${points} points, carrier in place`, async () => {
    const r = await sweepOnce(kind);
    assert.equal(r.eff.startHz, 470e6);
    assert.equal(r.eff.stopHz, 616e6);
    assert.equal(r.eff.pointCount, points);
    assert.equal(r.trace.length, points);
    assert.ok(Math.abs(carrierAt(r.trace) - 1 / 3) < 0.01, `carrier at ${carrierAt(r.trace)}`);
    assert.equal(r.warnings.some((w) => w.id === 'untested-profile'), kind !== 'networksa');
  });
}

test('rigol: points clamp to the 101-3001 the guide gives, and the range to the model', async () => {
  const r = await sweepOnce('rigol-dsa', { startHz: 0, stopHz: 9e9, pointCount: 5 });
  assert.equal(r.eff.pointCount, 101);
  assert.equal(r.opened.capabilities.maxFrequencyHz, 3.2e9);   // DSA832
  assert.equal(r.eff.stopHz, 3.2e9);
});

test('siglent: ASCII is set before the first trace (its old default was binary)', async () => {
  const r = await sweepOnce('siglent');
  const cmds = r.inst.state.commands;
  assert.ok(cmds.indexOf(':FORM:TRAC:DATA ASC') < cmds.findIndex((c) => c.startsWith(':TRAC:DATA?')));
});

test("fieldfox and anritsu: the range comes from the instrument's own MIN/MAX", async () => {
  assert.equal((await sweepOnce('fieldfox')).opened.capabilities.maxFrequencyHz, 6.5e9);
  assert.equal((await sweepOnce('anritsu')).opened.capabilities.maxFrequencyHz, 9e9);
});

test('owon: never asked *OPC?, which its guide does not list', async () => {
  const r = await sweepOnce('owon');
  assert.ok(!r.inst.state.commands.includes('*OPC?'));
});

test('trace parsing: plain commas, comma-space and a binary block', () => {
  assert.deepEqual(parseTrace({ line: '-1.5,-2,-3' }, 'ascii'), [-1.5, -2, -3]);
  assert.deepEqual(parseTrace({ block: Buffer.from('-1.39e+01, -7.1e+01') }, 'ascii'), [-13.9, -71]);
  const b = Buffer.alloc(8); b.writeFloatLE(-90.5, 0); b.writeFloatLE(-40.25, 4);
  assert.deepEqual(parseTrace({ block: b }, 'real32'), [-90.5, -40.25]);
});

test('addresses: host, host:port, several', () => {
  assert.deepEqual(parseAddresses('10.0.0.5, 10.0.0.6:5555'), [{ host: '10.0.0.5', port: 5025 }, { host: '10.0.0.6', port: 5555 }]);
});

test('under the real shell: discovery, configuration and a trace', async (t) => {
  const inst = await startFakeInstrument('rigol-dsa');
  class Plugin extends SoundBasePlugin {
    async discoverDevices() { return discoverDevices(this.config); }
    createSpectrumAnalyzerAdapter(d) { return createSpectrumAnalyzerAdapter(d, this.config); }
  }
  const h = await runPlugin(Plugin, { manifestPath: new URL('../soundbase-plugin.json', import.meta.url), handleSignals: false });
  t.after(async () => { await h.close(); await inst.close(); });
  const req = async (method, path, body) => {
    const res = await fetch(`${h.url}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  await req('PUT', '/config', { values: { addresses: `127.0.0.1:${inst.port}` } });
  const id = `scpi:127.0.0.1:${inst.port}`, dev = `/devices/${encodeURIComponent(id)}`;
  const { body } = await req('GET', '/devices');
  const d = body.devices.find((x) => x.id === id);
  assert.ok(d, JSON.stringify(body));
  assert.equal(d.product, PRODUCT);
  assert.match(d.name, /Rigol Technologies DSA832/);
  const applied = await req('POST', `${dev}/configuration`, { startHz: 470e6, stopHz: 616e6, pointCount: 601 });
  assert.equal(applied.status, 200);
  await req('POST', `${dev}/sweep/start`);
  let tr;
  for (let i = 0; i < 60 && !tr?.amplitudesDbm?.length; i++) { tr = (await req('GET', `${dev}/trace`)).body; await new Promise((r) => setTimeout(r, 50)); }
  await req('POST', `${dev}/sweep/stop`);
  assert.equal(tr.amplitudesDbm.length, 601);
});
