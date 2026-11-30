# SCPI Spectrum Analyzer for SoundBase

Live scan in SoundBase Desktop from a bench or handheld spectrum analyzer on the network, over SCPI. Give the plugin
the analyzer's address; it asks the analyzer who it is (`*IDN?`) and uses that family's commands, taken from the
maker's own programming guide.

## Supported

| Family | Port | Tested on hardware | Source |
|---|---|---|---|
| NetworkSA (tinySA / RF Explorer on the network) | 5025 | yes | NetworkSA firmware |
| Rigol DSA800 (DSA815 / 832 / 875) | 5555 | no | Rigol DSA800 Programming Guide |
| Rigol RSA3000 / RSA5000 | 5555 | no | Rigol RSA3000/RSA5000 Programming Guide |
| Siglent SSA3000X, SSA3000X Plus / -R, SVA1000X | 5025 | no | Siglent PG0703X, PG0703P |
| Keysight FieldFox (SA mode) | 5025 | no | Keysight FieldFox Programming Guide |
| Keysight N9322C | as set on the unit | no | Keysight N9322C Programmer's Guide |
| Rohde & Schwarz FPL1000 | 5025 | no | R&S FPL1000 User Manual |
| Anritsu Field Master MS2090A | 9001 | no | Anritsu MS2090A Programming Manual |
| OWON XSA1000 | as set on the unit | no | OWON XSA1000 Programming Guide |
| Anything else | 5025 | no | Standard SCPI (SENSe / INITiate / TRACe) |

Not yet: R&S FPC1000 and FPH (their manuals describe only VXI-11 over LAN, not a raw socket), and Keysight
N9320B, X-Series and R&S FSH (no public programming guide found). They may still work through Standard SCPI.

An untested family shows an info note in SoundBase. If the trace looks wrong, compare it with the instrument's own
screen, and choose a command set by hand in the device settings if Auto picked the wrong one. Reports from people
with these instruments are very welcome: open an issue with the `*IDN?` reply and what happened.

## Use it

1. In SoundBase Desktop, open **Plugins** and install **SCPI Spectrum Analyzer**.
2. In its **Settings**, enter the analyzer addresses, with `:port` when it isn't 5025, e.g.
   `192.168.1.50:5555, 192.168.1.60`.
3. In a project, open the live-scan settings (the gear beside **Live**) and pick the analyzer.

One app at a time can drive an analyzer over SCPI; close the maker's own remote software first.

## How a profile works

`driver/profiles.js` holds one entry per family: how to match its `*IDN?`, what to send once after connecting, how
to set the range and points (settable, fixed, or learned from the trace), how to sweep (single sweep and `*OPC?`, or
read while it sweeps continuously), and how to read the trace (ASCII or REAL,32, with or without a `#` block
header). Each entry names the guide and pages it came from. A new family is a new entry, built from its maker's
guide.

## Develop

Node 20 or newer.

```sh
npm install
npm run doctor && npm test && npm run smoke
```

`npm test` runs every profile against a fake instrument (`driver/fake-instrument.js`) and the whole plugin under
SoundBase's real plugin shell. To run it in SoundBase Desktop from this checkout, start SoundBase with
`SB_PLUGIN_DIRS` set to this folder's parent.

Built on the [SoundBase plugin template](https://github.com/soundbase-lab/soundbase-plugin-template). The plugin SDK
is Show Code's, under the Business Source License 1.1 (see LICENSE); its grant covers building and distributing
SoundBase plugins. Instrument names are their makers' trademarks; this plugin is not made or endorsed by them.
