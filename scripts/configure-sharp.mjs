import { readFileSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const v2Flags = [
  'cx16',
  'lahf_lm',
  'pni',
  'popcnt',
  'ssse3',
  'sse4_1',
  'sse4_2',
];

function supportsX64V2() {
  try {
    const cpuInfo = readFileSync('/proc/cpuinfo', 'utf8');
    const processors = [...cpuInfo.matchAll(/^flags\s*:\s*(.+)$/gm)];
    return (
      processors.length > 0 &&
      processors.every(([, line]) => {
        const flags = new Set(line.split(/\s+/));
        return v2Flags.every((flag) => flags.has(flag));
      })
    );
  } catch {
    // Some containers do not expose CPU flags. WASM works on both CPUs.
    return false;
  }
}

if (
  process.platform === 'linux' &&
  process.arch === 'x64' &&
  (process.env.NORDICLUX_SHARP_WASM === '1' || !supportsX64V2())
) {
  // The native library can execute an unsupported instruction during loading,
  // before Sharp gets to its feature check. Make the native addon unavailable
  // so Sharp itself selects the matching WASM binding, including inside Next.js.
  require.resolve('@img/sharp-wasm32/sharp.node');

  for (const platform of ['linux-x64', 'linuxmusl-x64']) {
    let file;
    try {
      file = require.resolve(`@img/sharp-${platform}/sharp.node`);
    } catch (error) {
      if (error.code === 'MODULE_NOT_FOUND') continue;
      throw error;
    }
    renameSync(file, `${file}.disabled`);
  }

  process.stdout.write('Sharp configured to use WebAssembly on Linux x64.\n');
}
