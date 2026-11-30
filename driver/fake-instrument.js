// A pretend SCPI analyzer for tests. `kind` picks which family it imitates, as its maker's guide describes it:
//   networksa  points 2-1024, *OPC?, comma-separated trace
//   rigol-dsa  *IDN? "Rigol Technologies,DSA832,...", points 101-3001, ASCII trace in a #9 block with ", "
//   siglent    *IDN? "Siglent Technologies,SSA3032X,...", no points command (fixed 751), plain comma trace
//   owon       *IDN? "OWON,XSA1036,...", no *OPC?, sweeps continuously, fixed-width comma trace
//   standard   *IDN? "Acme,SA1,...", standard SENSe commands, settable points
// Every trace has one carrier a third of the way across.

import net from 'node:net';

const IDN = {
  networksa: 'MuffStuff,rf-dongle,rf-test,fake1',
  'rigol-dsa': 'Rigol Technologies,DSA832,DSA8A0000001,00.01.02.00.02',
  siglent: 'Siglent Technologies,SSA3032X,SSA3XAAA000001,1.2.9.2',
  owon: 'OWON,XSA1036,1234567,V1.0',
  standard: 'Acme,SA1,0001,1.0',
  fieldfox: 'Keysight Technologies,N9914B,MY00000001,A.10.17',
  anritsu: 'Anritsu,MS2090A,1234567,2023.2.1',
};
const LIMITS = { fieldfox: [9e3, 6.5e9], anritsu: [9e3, 9e9] };
const POINTS = { networksa: [2, 1024], 'rigol-dsa': [101, 3001], standard: [2, 40001], fieldfox: [2, 10001], anritsu: [10, 4001] };
const FIXED = { siglent: 751, owon: 601 };

export async function startFakeInstrument(kind) {
  const st = { start: 1e6, stop: 1e9, points: FIXED[kind] ?? 601, cont: true, format: kind === 'siglent' ? 'REAL' : 'ASC', commands: [] };
  const sockets = new Set();
  const srv = net.createServer((s) => {
    sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {});
    let buf = '';
    s.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        for (const raw of line.split(';')) handle(s, raw.trim());
      }
    });
  });
  const trace = () => Array.from({ length: st.points }, (_, k) => (Math.abs(k - Math.round(st.points / 3)) <= 1 ? -40 : -95 + (k % 4)));
  function handle(s, raw) {
    if (!raw) return;
    st.commands.push(raw);
    const c = raw.replace(/^:/, '').toUpperCase().replace(/^SENS(E)?:/, '');
    const [cmd, arg] = c.split(/\s+/);
    const out = (x) => s.write(`${x}\n`);
    if (cmd === '*IDN?') return out(IDN[kind]);
    if (cmd === '*OPC?') return kind === 'owon' ? undefined : out(kind === 'fieldfox' ? '+1' : '1');
    if (LIMITS[kind] && /^FREQ:(STAR|STOP)\?$/.test(cmd) && /^(MIN|MAX)$/.test(arg ?? '')) return out(String(LIMITS[kind][arg === 'MIN' ? 0 : 1]));
    if (cmd === 'FREQ:STAR?') return out(kind === 'siglent' ? st.start.toExponential(6) : st.start.toFixed(0));
    if (cmd === 'FREQ:STOP?') return out(kind === 'siglent' ? st.stop.toExponential(6) : st.stop.toFixed(0));
    if (cmd === 'FREQ:STAR') st.start = Number(arg);
    else if (cmd === 'FREQ:STOP') st.stop = Number(arg);
    else if (cmd === 'DISP:POIN' && kind === 'anritsu') st.points = Math.min(4001, Math.max(10, Number(arg)));
    else if (cmd === 'DISP:POIN?' && kind === 'anritsu') return out(String(st.points));
    else if (cmd === 'SWE:POIN' && POINTS[kind]) st.points = Math.min(POINTS[kind][1], Math.max(POINTS[kind][0], Number(arg)));
    else if (cmd === 'SWE:POIN?' && POINTS[kind]) return out(String(st.points));
    else if (cmd === 'SWE:TIME?' && kind === 'standard') return out('0.25');
    else if (/^FORM/.test(cmd)) st.format = /ASC/.test(arg) ? 'ASC' : 'REAL';
    else if (/^TRAC(:DATA)?\?$/.test(cmd)) {
      if (kind === 'siglent' && st.format !== 'ASC') return out('binary would be here');   // the old default
      if (kind === 'rigol-dsa') {
        const body = trace().map((v) => v.toExponential(6)).join(', ');
        return s.write(`#9${String(body.length).padStart(9, '0')}${body}\n`);
      }
      if (kind === 'anritsu') {                       // always a # block, ASCII inside
        const body = trace().join(',');
        return s.write(`#${String(body.length).length}${body.length}${body}\n`);
      }
      if (kind === 'owon') return out(trace().map((v) => v.toFixed(3).padStart(7)).join(','));
      return out(trace().join(','));
    }
  }
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return {
    port: srv.address().port, state: st,
    dropConnections() { for (const s of sockets) s.destroy(); },
    async close() { for (const s of sockets) s.destroy(); await new Promise((r) => srv.close(r)); },
  };
}
