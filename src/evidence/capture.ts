import { StringDecoder } from 'node:string_decoder';
import { scrubTail } from './scrub.js';

/**
 * Collects ONE stream of a command. stdout and stderr each get their own: in a shared buffer a chunk of one lands in
 * the middle of the other and splits a secret, which then no longer matches.
 */
export function streamCapture(keep: number): { push: (chunk: Buffer) => void; end: (secrets: string[]) => { text: string; cut: boolean } } {
  const decoder = new StringDecoder('utf8');
  let text = '';
  let cut = false;
  return {
    push(chunk) {
      text += decoder.write(chunk);
      if (text.length > keep * 2) {
        text = text.slice(-keep);
        cut = true;
      }
    },
    end(secrets) {
      return { text: scrubTail(text + decoder.end(), secrets, cut), cut };
    },
  };
}

/** The last `max` characters, without a leading partial line unless that would leave nothing. */
function tail(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return ''; // slice(-0) would return everything
  const kept = text.slice(-max);
  const nl = kept.indexOf('\n');
  return nl >= 0 && nl < kept.length - 1 ? kept.slice(nl + 1) : kept;
}

const LABEL = '\n[stderr]\n';

/**
 * stdout, then stderr under a label, within `max` characters. Over the limit, each keeps at least half and the shorter
 * one's unused share goes to the other, so neither pushes the other's end out. Takes SCRUBBED text only.
 */
export function joinStreams(out: string, err: string, max: number): { text: string; cut: boolean } {
  const room = err === '' ? max : max - LABEL.length;
  const half = Math.floor(room / 2);
  const errKeep = Math.min(err.length, Math.max(half, room - out.length));
  const outKeep = Math.min(out.length, room - errKeep);
  const o = tail(out, outKeep);
  const e = tail(err, errKeep);
  return { text: e === '' ? o : `${o}${LABEL}${e}`, cut: o.length < out.length || e.length < err.length };
}
