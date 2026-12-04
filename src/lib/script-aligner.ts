export interface ScriptToken {
  index: number;
  text: string;
  norm: string;
  isSpeakable: boolean;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;
const TOKEN_SPLIT_RE =
  /([\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]|[A-Za-z0-9]+(?:'[A-Za-z0-9]+)*)/g;

/**
 * Tokenize a teleprompter script into speakable units (individual CJK characters
 * and Latin/digit words) while preserving whitespace, newlines, and punctuation
 * as non-speakable tokens for exact `whitespace-pre-wrap` rendering.
 */
export function tokenizeScript(script: string): ScriptToken[] {
  if (!script) return [];

  const tokens: ScriptToken[] = [];
  let lastIndex = 0;

  for (const match of script.matchAll(TOKEN_SPLIT_RE)) {
    const matchText = match[0];
    const matchIndex = match.index ?? 0;

    if (matchIndex > lastIndex) {
      tokens.push({
        index: tokens.length,
        text: script.slice(lastIndex, matchIndex),
        norm: '',
        isSpeakable: false,
      });
    }

    tokens.push({
      index: tokens.length,
      text: matchText,
      norm: matchText.toLowerCase(),
      isSpeakable: true,
    });

    lastIndex = matchIndex + matchText.length;
  }

  if (lastIndex < script.length) {
    tokens.push({
      index: tokens.length,
      text: script.slice(lastIndex),
      norm: '',
      isSpeakable: false,
    });
  }

  return tokens;
}

/**
 * Normalize spoken transcript text into speakable units (CJK chars + Latin/digit words),
 * stripping punctuation and whitespace.
 */
export function normalizeSpeechUnits(transcript: string): string[] {
  if (!transcript) return [];
  const units: string[] = [];
  for (const match of transcript.matchAll(TOKEN_SPLIT_RE)) {
    const unit = match[0].toLowerCase();
    if (unit && (CJK_CHAR_RE.test(unit) || /[a-z0-9]/.test(unit))) {
      units.push(unit);
    }
  }
  return units;
}

interface MatchCandidate {
  pos: number;
  matched: number;
  score: number;
}

/**
 * Measure how well the suffix of `tail` aligns ending at `endPos` in `speakableNorms`.
 * Tolerates at most one 1-unit ASR skip/substitution when >= 2 units match.
 */
function scoreTailEndingAt(
  speakableNorms: string[],
  endPos: number,
  tail: string[],
): number {
  let sIdx = endPos;
  let tIdx = tail.length - 1;
  if (sIdx < 0 || tIdx < 0 || speakableNorms[sIdx] !== tail[tIdx]) {
    return 0;
  }

  let matched = 1;
  let skipsUsed = 0;
  sIdx -= 1;
  tIdx -= 1;

  while (sIdx >= 0 && tIdx >= 0) {
    if (speakableNorms[sIdx] === tail[tIdx]) {
      matched += 1;
      sIdx -= 1;
      tIdx -= 1;
      continue;
    }

    if (skipsUsed >= 1) {
      break;
    }

    // Try skipping 1 unit in script (speaker skipped a char/word)
    if (sIdx - 1 >= 0 && speakableNorms[sIdx - 1] === tail[tIdx]) {
      skipsUsed += 1;
      sIdx -= 1;
      continue;
    }

    // Try skipping 1 unit in ASR tail (ASR inserted a filler/noise unit)
    if (tIdx - 1 >= 0 && speakableNorms[sIdx] === tail[tIdx - 1]) {
      skipsUsed += 1;
      tIdx -= 1;
      continue;
    }

    // Try 1-for-1 homophone/substitution if the preceding unit matches
    if (sIdx - 1 >= 0 && tIdx - 1 >= 0 && speakableNorms[sIdx - 1] === tail[tIdx - 1]) {
      skipsUsed += 1;
      sIdx -= 1;
      tIdx -= 1;
      continue;
    }

    break;
  }

  return matched;
}

/**
 * Advance the speakable-token cursor using a lookahead sliding window with
 * ASR homophone/skip tolerance and a wider >=3-unit fallback scan for skip/re-read recovery.
 */
export function advanceScriptCursor(
  tokens: ScriptToken[],
  currentSpeakablePos: number,
  spokenText: string,
): number {
  const speakableNorms: string[] = [];
  for (const token of tokens) {
    if (token.isSpeakable) {
      speakableNorms.push(token.norm);
    }
  }

  if (speakableNorms.length === 0) {
    return currentSpeakablePos;
  }

  const units = normalizeSpeechUnits(spokenText);
  if (units.length === 0) {
    return currentSpeakablePos;
  }

  const tail = units.slice(-10);
  const tailWithoutLast = tail.length >= 3 ? tail.slice(0, -1) : [];
  const tailWithoutLastTwo = tail.length >= 5 ? tail.slice(0, -2) : [];
  const basePos = Math.max(0, currentSpeakablePos);
  const winStart = Math.max(0, basePos - 2);
  const winEnd = Math.min(speakableNorms.length - 1, basePos + 28);

  let best: MatchCandidate | null = null;

  for (let pos = winStart; pos <= winEnd; pos += 1) {
    // Only move forward (or from -1 to >= 0) inside the normal sliding window
    if (pos <= currentSpeakablePos) continue;

    let matched = scoreTailEndingAt(speakableNorms, pos, tail);
    if (matched < 2 && tailWithoutLast.length >= 2) {
      // Tolerate a noisy final interim unit
      matched = Math.max(matched, scoreTailEndingAt(speakableNorms, pos, tailWithoutLast));
    }
    if (matched < 3 && tailWithoutLastTwo.length >= 3) {
      // Tolerate a 2-unit homophone/ASR tail (e.g. English brand name) when >= 3 prior units match
      const m2 = scoreTailEndingAt(speakableNorms, pos, tailWithoutLastTwo);
      if (m2 >= 3) {
        matched = Math.max(matched, m2);
      }
    }

    const isSmoothSingleStep =
      matched === 1 && pos >= basePos && pos <= basePos + 4 && tail.length <= 2;

    if (matched >= 2 || isSmoothSingleStep) {
      const distance = Math.abs(pos - (basePos + 1));
      const score = matched * 12 - distance;
      if (!best || score > best.score) {
        best = { pos, matched, score };
      }
    }
  }

  if (best) {
    return best.pos;
  }

  // Wider fallback scan across the full script for >= 3 consecutive matched units (skip/re-read recovery)
  const scanTail = tail.length >= 3 ? tail : [];
  if (scanTail.length >= 3) {
    let fallbackBest: MatchCandidate | null = null;
    for (let pos = 2; pos < speakableNorms.length; pos += 1) {
      // Check exact >= 3 consecutive units at the end of scanTail (or scanTail[:-1])
      for (const candidateTail of tailWithoutLast.length >= 3 ? [scanTail, tailWithoutLast] : [scanTail]) {
        let consec = 0;
        let s = pos;
        let t = candidateTail.length - 1;
        while (s >= 0 && t >= 0 && speakableNorms[s] === candidateTail[t]) {
          consec += 1;
          s -= 1;
          t -= 1;
        }
        if (consec >= 3) {
          const distance = Math.abs(pos - basePos);
          const score = consec * 20 - distance * 0.25;
          if (!fallbackBest || score > fallbackBest.score) {
            fallbackBest = { pos, matched: consec, score };
          }
        }
      }
    }
    if (fallbackBest) {
      return fallbackBest.pos;
    }
  }

  return currentSpeakablePos;
}

/**
 * Extract the last 1–3 sentences or clauses from a live meeting transcript
 * so one-click "抓听秒答" captures the opponent's recent question cleanly.
 */
export function extractRecentQuestion(transcript: string, maxChars = 220): string {
  const trimmed = transcript.trim();
  if (!trimmed) return '';

  const rawClauses = trimmed
    .split(/[。？！?!\n]+/)
    .map((part) => part.replace(/^\[\d{2}:\d{2}\]\s*/, '').trim())
    .filter(Boolean);

  if (rawClauses.length === 0) {
    return trimmed.slice(-maxChars);
  }

  const selected: string[] = [];
  let totalLen = 0;

  for (let i = rawClauses.length - 1; i >= 0 && selected.length < 3; i -= 1) {
    const clause = rawClauses[i];
    const nextLen = totalLen + (selected.length > 0 ? 1 : 0) + clause.length;
    if (selected.length > 0 && nextLen > maxChars) {
      break;
    }
    selected.unshift(clause);
    totalLen = nextLen;
  }

  const joined = selected.join(' ');
  return joined.length > maxChars ? joined.slice(-maxChars).trim() : joined;
}
