import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * interop-ffi-error-model — gate check for the errno/Result mapping
 * discipline at FFI boundaries. A 22-entry Linux errno table (number, name,
 * description) backs three classes (retryable / fatal / permanent), the
 * canonical message format `EAGAIN(11): Resource temporarily unavailable`,
 * and a retry policy that only retries retryable errnos. The check
 * self-tests those invariants live, then scans project sources for raw
 * errno returns that cross the boundary unmapped and retry loops that
 * reference permanent errnos.
 */

interface ErrnoEntry { name: string; no: number; desc: string }

const ERRNO: readonly ErrnoEntry[] = [
  { name: 'EPERM', no: 1, desc: 'Operation not permitted' },
  { name: 'ENOENT', no: 2, desc: 'No such file or directory' },
  { name: 'ESRCH', no: 3, desc: 'No such process' },
  { name: 'EINTR', no: 4, desc: 'Interrupted system call' },
  { name: 'EIO', no: 5, desc: 'I/O error' },
  { name: 'EBADF', no: 9, desc: 'Bad file descriptor' },
  { name: 'EAGAIN', no: 11, desc: 'Resource temporarily unavailable' },
  { name: 'ENOMEM', no: 12, desc: 'Cannot allocate memory' },
  { name: 'EACCES', no: 13, desc: 'Permission denied' },
  { name: 'EFAULT', no: 14, desc: 'Bad address' },
  { name: 'EBUSY', no: 16, desc: 'Device or resource busy' },
  { name: 'EEXIST', no: 17, desc: 'File exists' },
  { name: 'ENOTDIR', no: 20, desc: 'Not a directory' },
  { name: 'EISDIR', no: 21, desc: 'Is a directory' },
  { name: 'EINVAL', no: 22, desc: 'Invalid argument' },
  { name: 'EMFILE', no: 24, desc: 'Too many open files' },
  { name: 'ENOSPC', no: 28, desc: 'No space left on device' },
  { name: 'EPIPE', no: 32, desc: 'Broken pipe' },
  { name: 'ENAMETOOLONG', no: 36, desc: 'File name too long' },
  { name: 'ELOOP', no: 40, desc: 'Too many levels of symbolic links' },
  { name: 'EOVERFLOW', no: 75, desc: 'Value too large for defined data type' },
  { name: 'ETIMEDOUT', no: 110, desc: 'Connection timed out' },
];
const RETRYABLE = new Set(['EINTR', 'EAGAIN', 'EBUSY']);
const FATAL = new Set(['EIO', 'EBADF', 'ENOMEM', 'EFAULT']);

function entry(name: string): ErrnoEntry {
  return ERRNO.find((e) => e.name === name) ?? { name: 'EUNKNOWN', no: 0, desc: 'Unknown error' };
}
function classify(name: string): 'retryable' | 'fatal' | 'permanent' {
  if (RETRYABLE.has(name)) return 'retryable';
  if (FATAL.has(name)) return 'fatal';
  return 'permanent';
}
function formatErrno(name: string): string {
  const e = entry(name);
  return `${e.name}(${e.no}): ${e.desc}`;
}

/** Live invariant checks over the errno table — run before every source scan. */
function selfTest(): { ok: boolean; details: string[] } {
  const details: string[] = [];
  const numbers = ERRNO.map((e) => e.no);
  const uniqueNumbers = new Set(numbers).size === numbers.length;
  details.push(`errno table: ${ERRNO.length} entries, ${uniqueNumbers ? 'unique numbers' : 'DUPLICATE numbers'}`);
  const wellClassified = [...RETRYABLE, ...FATAL].every((n) => ERRNO.some((e) => e.name === n));
  details.push(`classification covers every declared class member: ${wellClassified ? 'yes' : 'NO'}`);
  const retryOk = classify('EAGAIN') === 'retryable' && classify('EINTR') === 'retryable';
  const fatalOk = classify('EFAULT') === 'fatal' && classify('ENOMEM') === 'fatal';
  const permOk = classify('EINVAL') === 'permanent' && classify('ENOENT') === 'permanent';
  details.push(`classify: EAGAIN/EINTR retryable (${retryOk}), EFAULT/ENOMEM fatal (${fatalOk}), EINVAL/ENOENT permanent (${permOk})`);
  const fmtOk = formatErrno('EAGAIN') === 'EAGAIN(11): Resource temporarily unavailable';
  details.push(`message format round-trip: ${formatErrno('EAGAIN')}`);
  return { ok: uniqueNumbers && wellClassified && retryOk && fatalOk && permOk && fmtOk, details };
}

const m: Module = {
  id: 'interop-ffi-error-model',
  name: 'FFI Error Model',
  category: 'interop',
  description: 'Enforces the errno/Result mapping discipline at FFI boundaries: a self-tested errno table with retryable/fatal/permanent classes, canonical messages, and a scan for unmapped errno returns and permanent-errno retry loops.',
  keywords: ['errno', 'result', 'ffi', 'retry', 'error', 'classify'],
  features: [
    { id: 'interop-ffi-error-model:errno-map', name: 'Errno map', description: 'A 22-entry Linux errno table (number, name, description) backs both the emitted model and the boundary scan; uniqueness is verified live each run.', kind: 'utility' },
    { id: 'interop-ffi-error-model:classify', name: 'Classification', description: 'Every errno maps to retryable (EINTR/EAGAIN/EBUSY), fatal (EIO/EBADF/ENOMEM/EFAULT) or permanent — the class decides what the caller may do with the failure.', kind: 'utility' },
    { id: 'interop-ffi-error-model:retry-policy', name: 'Retry policy', description: 'Retry loops are audited: retrying is only legitimate for the retryable class; retry code that references permanent errnos (EINVAL/EPERM/ENOENT) is flagged.', kind: 'check' },
    { id: 'interop-ffi-error-model:message-format', name: 'Message format', description: 'Canonical boundary messages follow `NAME(number): description` (e.g. EAGAIN(11): Resource temporarily unavailable), verified by a round-trip self-test on every run.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'interop-ffi-error-model:discipline',
      name: 'errno/Result boundary discipline',
      severity: 'error',
      description: 'Self-tests the errno model, then flags unmapped errno returns crossing FFI boundaries and permanent-errno retry loops.',
      run(gctx: GateContext): CheckResult {
        const id = 'interop-ffi-error-model:discipline';
        try {
          const self = selfTest();
          const details: string[] = [...self.details];
          let unmapped = 0;
          let retryMisuse = 0;
          const files = gctx.listFiles('.', (rel) => /\.(?:[cm]?[jt]s)$/.test(rel));
          const MAPPING_HINT = /mapErrno|toResult|FfiError|Result\.|classifyErrno|FA_ERRNO|fromErrno|formatErrno/i;
          for (const rel of files.slice(0, 300)) {
            const text = gctx.readFileText(rel);
            if (text === null) continue;
            // only FFI-relevant files (dlopen/dlsym/ffi/napi/wasm/errno mentions) participate in the boundary scan
            if (!/\b(?:dlopen|dlsym|ffi|napi|wasm|errno)\b/i.test(text)) continue;
            const fileLines = text.split('\n');
            fileLines.forEach((line, i) => {
              if (/return\s+-\s*\d{1,3}\s*;/.test(line)) {
                const window = fileLines.slice(Math.max(0, i - 3), i + 4).join('\n');
                if (!MAPPING_HINT.test(window)) {
                  unmapped++;
                  if (details.length < 40) details.push(`${rel}:${i + 1}: raw negative errno return crosses the boundary unmapped — wrap in mapErrno()/toResult() before it leaves the FFI layer`);
                }
              }
              if (/\bretry\b|backoff/i.test(line)) {
                if (/\bE(?:PERM|INVAL|NOENT)\b/.test(line)) {
                  retryMisuse++;
                  if (details.length < 40) details.push(`${rel}:${i + 1}: retry loop references a permanent errno — only the retryable class (EINTR/EAGAIN/EBUSY) may be retried`);
                }
              }
            });
          }
          details.push(`scanned ${Math.min(files.length, 300)} source file(s): ${unmapped} unmapped errno return(s), ${retryMisuse} permanent-errno retry reference(s)`);
          if (!self.ok) return { check: id, status: 'fail', severity: 'error', summary: 'errno model self-test failed — the table or classification invariants are broken', details };
          if (unmapped > 0 || retryMisuse > 0) {
            return { check: id, status: 'fail', severity: 'error', summary: `${unmapped} unmapped errno return(s) and ${retryMisuse} permanent-errno retry reference(s) violate the boundary discipline`, details };
          }
          return { check: id, status: 'pass', severity: 'error', summary: `errno model self-tested (${ERRNO.length} errnos, 3 classes) and every scanned FFI boundary maps errors to Result`, details };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    try { ctx.registerCheck(check); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
