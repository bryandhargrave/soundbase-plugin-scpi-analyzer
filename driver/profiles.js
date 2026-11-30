// How each instrument family speaks SCPI, taken from its maker's published programming guide (named in `source`).
// A profile is picked by matching the *IDN? reply. Anything unrecognised gets `standard`: the SCPI-99 SENSe and
// TRACe commands most bench analyzers share.
//
// Fields:
//   match(idn)     idn = { manufacturer, model, serial, firmware } from *IDN?
//   tested         true only when run against the real instrument
//   setup          commands sent once after connecting
//   setStart/Stop  (hz) => command;  queryStart/queryStop: read back what the instrument settled on
//   points         { set: n => cmd, query, min, max } settable;  { fixed: n } fixed;  { fromTrace: true } learn it
//   sweep          'single': trigger with sweepCmd and wait for its reply;  'continuous': just read the latest trace
//   trace          { query, format: 'ascii' | 'real32' }
//   range(model)   { minFrequencyHz, maxFrequencyHz } for that model, from the guide or data sheet

const hz = (v) => Math.round(v).toString();

/** The top frequency from a model number, e.g. DSA832 -> 3.2 GHz; `fallback` GHz for an unknown model. */
function modelGHz(model, re, table, fallback) {
  const m = re.exec(model ?? '');
  return Math.round((m && table[Number(m[1])] || fallback) * 1e9);
}

export const PROFILES = [
  {
    id: 'networksa',
    label: 'NetworkSA (MuffStuff)',
    tested: true,
    source: 'NetworkSA firmware, SCPI on port 5025 (main/scpi_parse.h)',
    match: (i) => /^MuffStuff$/i.test(i.manufacturer) && /rf-dongle|NetworkSA/i.test(i.model),
    setup: [],
    setStart: (v) => `:FREQ:STAR ${hz(v)}`, setStop: (v) => `:FREQ:STOP ${hz(v)}`,
    queryStart: ':FREQ:STAR?', queryStop: ':FREQ:STOP?',
    points: { set: (n) => `:SWE:POIN ${n}`, query: ':SWE:POIN?', min: 2, max: 1024 },
    sweep: 'single', sweepCmd: ':INIT:IMM;*OPC?',
    trace: { query: ':TRAC:DATA? TRACE1', format: 'ascii' },
    range: () => ({ minFrequencyHz: 100_000, maxFrequencyHz: 6_000_000_000 }),
  },
  {
    id: 'rigol-dsa800',
    label: 'Rigol DSA800',
    tested: false,
    source: 'Rigol DSA800 Programming Guide (Aug 2016): *IDN? 2-72, :INIT:CONT 2-75, :INIT 2-76, *OPC? 2-73, ' +
      ':FORM 2-64, :FREQ:STAR/STOP 2-130, :SWE:POIN 101-3001 2-148, :TRAC:DATA? 2-188, socket port 5555 3-2',
    defaultPort: 5555,
    match: (i) => /^Rigol/i.test(i.manufacturer) && /^DSA8/i.test(i.model),
    setup: [':CONF:SAN', ':INIT:CONT OFF', ':FORM:TRAC:DATA ASC', ':UNIT:POW DBM'],
    setStart: (v) => `:SENS:FREQ:STAR ${hz(v)}`, setStop: (v) => `:SENS:FREQ:STOP ${hz(v)}`,
    queryStart: ':SENS:FREQ:STAR?', queryStop: ':SENS:FREQ:STOP?',
    points: { set: (n) => `:SENS:SWE:POIN ${n}`, query: ':SENS:SWE:POIN?', min: 101, max: 3001 },
    sweep: 'single', sweepCmd: ':INIT;*OPC?',
    trace: { query: ':TRAC:DATA? TRACE1', format: 'ascii' },
    // DSA815 / 832 / 875: the digits after DSA8 are the top frequency in hundreds of MHz
    range: (m) => ({ minFrequencyHz: 9_000, maxFrequencyHz: modelGHz(m, /^DSA8(\d\d)/, { 15: 1.5, 32: 3.2, 75: 7.5 }, 7.5) }),
  },
  {
    id: 'rigol-rsa',
    label: 'Rigol RSA3000 / RSA5000',
    tested: false,
    source: 'Rigol RSA3000/RSA5000 Series Programming Guide (Jan 2018): *IDN? 2-83, :INST:SEL 2-89 (wait 8 s after ' +
      'switching), :CONF:SAN 2-45, :INIT:CONT/:INIT 2-87, :FORM 2-80, :FREQ:STAR/STOP 2-143, :SWE:POIN 101-10001 ' +
      '2-160, :TRAC:DATA?, socket port 5555',
    defaultPort: 5555,
    match: (i) => /^Rigol/i.test(i.manufacturer) && /^RSA[35]/i.test(i.model),
    setup: [':INST:SEL SA', ':CONF:SAN', ':INIT:CONT OFF', ':FORM:TRAC:DATA ASC', ':UNIT:POW DBM'],
    setupWaitMs: 8_000,
    setStart: (v) => `:SENS:FREQ:STAR ${hz(v)}`, setStop: (v) => `:SENS:FREQ:STOP ${hz(v)}`,
    queryStart: ':SENS:FREQ:STAR?', queryStop: ':SENS:FREQ:STOP?',
    points: { set: (n) => `:SENS:SWE:POIN ${n}`, query: ':SENS:SWE:POIN?', min: 101, max: 10_001 },
    sweep: 'single', sweepCmd: ':INIT;*OPC?',
    trace: { query: ':TRAC:DATA? TRACE1', format: 'ascii' },
    // RSA3015/3030/3045 and RSA5032/5065: the last two digits are the top frequency in hundreds of MHz
    range: (m) => ({ minFrequencyHz: 9_000, maxFrequencyHz: modelGHz(m, /^RSA\d(\d\d)/, { 15: 1.5, 30: 3.0, 45: 4.5, 32: 3.2, 65: 6.5 }, 6.5) }),
  },
  {
    id: 'siglent-ssa3000x',
    label: 'Siglent SSA3000X / SSA3000X Plus / SSA3000X-R / SVA1000X',
    tested: false,
    source: 'Siglent PG0703P_E02B (SSA3000X Plus, SSA3000X-R, SVA1000X) and PG0703X-E04A (SSA3000X): *IDN? p13, ' +
      'port 5025 p5, :INST SA p24, :FREQ:STAR/STOP p26, :INIT:CONT/:INIT p37-38, *OPC? p14, :FORM p44 (the SSA3000X ' +
      'defaults to REAL, so ASCii is set explicitly), :TRAC:DATA? p44. No sweep-points command in SA mode: the ' +
      'trace length sets the points.',
    defaultPort: 5025,
    match: (i) => /^Siglent/i.test(i.manufacturer) && /^(SSA30|SVA10)/i.test(i.model),
    setup: [':INST SA', ':INIT:CONT OFF', ':FORM:TRAC:DATA ASC', ':UNIT:POW DBM'],
    setStart: (v) => `:SENS:FREQ:STAR ${hz(v)}`, setStop: (v) => `:SENS:FREQ:STOP ${hz(v)}`,
    queryStart: ':SENS:FREQ:STAR?', queryStop: ':SENS:FREQ:STOP?',
    points: { fromTrace: true },
    sweep: 'single', sweepCmd: ':INIT;*OPC?',
    trace: { query: ':TRAC:DATA? 1', format: 'ascii' },
    // SSA3015/3021/3032, SVA1015/1032: the last two digits are the top frequency in hundreds of MHz
    range: (m) => ({ minFrequencyHz: 9_000, maxFrequencyHz: modelGHz(m, /^(?:SSA30|SVA10)(\d\d)/, { 15: 1.5, 21: 2.1, 32: 3.2 }, 3.2) }),
  },
  {
    id: 'owon-xsa',
    label: 'OWON XSA1000',
    tested: false,
    source: 'OWON XSA1000 Series Spectrum Analyzer Programming Guide (2018): *IDN?, [:INITiate]:CONTinuous, ' +
      '[:SENSe]:FREQuency:STARt/STOP, [:SENSe]:BANDwidth[:RESolution], :TRACe[:DATA]? (comma-separated, fixed width). ' +
      'The guide has no sweep-points command and no single-sweep trigger, so the trace is read while it sweeps ' +
      'continuously and its length sets the points.',
    match: (i) => /^OWON$/i.test(i.manufacturer) && /^XSA/i.test(i.model),
    opc: false,   // *OPC? isn't in OWON's guide
    setup: [':INIT:CONT 1'],
    setStart: (v) => `:FREQ:STAR ${hz(v)}`, setStop: (v) => `:FREQ:STOP ${hz(v)}`,
    queryStart: ':FREQ:STAR?', queryStop: ':FREQ:STOP?',
    points: { fromTrace: true },
    sweep: 'continuous',
    trace: { query: ':TRAC? TRACE1', format: 'ascii' },
    // the guide gives no per-model range: the instrument clamps, and the read-back reports what it took
    range: () => ({ minFrequencyHz: 9_000, maxFrequencyHz: 7_500_000_000 }),
  },
  {
    id: 'standard',
    label: 'Standard SCPI',
    tested: false,
    source: 'SCPI-99 SENSe:FREQuency, SENSe:SWEep:POINts, INITiate, TRACe:DATA; IEEE 488.2 *IDN?, *OPC?',
    match: () => true,
    setup: [':INIT:CONT OFF', ':FORM ASC'],
    setStart: (v) => `:SENS:FREQ:STAR ${hz(v)}`, setStop: (v) => `:SENS:FREQ:STOP ${hz(v)}`,
    queryStart: ':SENS:FREQ:STAR?', queryStop: ':SENS:FREQ:STOP?',
    points: { set: (n) => `:SENS:SWE:POIN ${n}`, query: ':SENS:SWE:POIN?', min: 2, max: 40_001 },
    sweep: 'single', sweepCmd: ':INIT:IMM;*OPC?',
    sweepTime: { query: ':SENS:SWE:TIME?', unit: 's' },
    trace: { query: ':TRAC:DATA? TRACE1', format: 'ascii' },
    range: () => ({ minFrequencyHz: 9_000, maxFrequencyHz: 26_500_000_000 }),
  },
];

/** "Keysight Technologies,N9320B,CN123,A.01" -> { manufacturer, model, serial, firmware } */
export function parseIdn(reply) {
  const [manufacturer = '', model = '', serial = '', firmware = ''] = reply.split(',').map((s) => s.trim());
  return { manufacturer, model, serial, firmware };
}

export function pickProfile(idn, forced) {
  if (forced && forced !== 'auto') return PROFILES.find((p) => p.id === forced) ?? PROFILES.at(-1);
  return PROFILES.find((p) => p.match(idn));
}
