// Файл Guitar Pro -> простой список дорожек и нот, на котором учится ИИ (riffai.js, leadai.js)
function kindOf(track, staff) {
  if (staff.isPercussion || track.isPercussion) return 'drums';
  const p = track.playbackInfo.program;
  if (p >= 32 && p <= 39) return 'bass';
  if (p >= 24 && p <= 31) return 'guitar';
  return 'other';
}
function drumNumber(note, track) {
  const n = note.percussionArticulation;
  const a = track.percussionArticulations[n];
  return a ? a.outputMidiNumber : n;
}
function beatDuration(b) {
  let n = 1;
  let d = b.duration;
  if (d < 0) { n = -d; d = 1; }
  if (b.dots === 1) { n *= 3; d *= 2; } else if (b.dots === 2) { n *= 7; d *= 4; }
  if (b.tupletNumerator > 0 && b.tupletDenominator > 0) { n *= b.tupletDenominator; d *= b.tupletNumerator; }
  return [n, d];
}
function toNote(n, track, strings, drums) {
  return {
    string: drums ? 0 : strings - n.string, // в файле 1 = нижняя струна, здесь 0 = верхняя
    fret: drums ? drumNumber(n, track) : n.fret,
    tie: n.isTieDestination, dead: n.isDead, ghost: n.isGhost, staccato: n.isStaccato,
    hp: n.isHammerPullOrigin, slide: n.slideOutType !== 0,
    leftHandVibrato: n.vibrato !== 0 || n.beat.vibrato !== 0,
    bend: n.hasBend && n.maxBendPoint ? { tone: n.maxBendPoint.value * 25 } : null, // 100 = целый тон
  };
}
export function scoreToParts(score) {
  const bars = score.masterBars;
  const tempo = [{ measure: 0, bpm: score.tempo }];
  const parts = score.tracks.map((track) => {
    const staff = track.staves[0];
    const kind = kindOf(track, staff);
    const drums = kind === 'drums';
    const tuning = [...staff.stringTuning.tunings];
    return {
      kind,
      name: track.name,
      data: {
        instrumentId: track.playbackInfo.program,
        tuning,
        automations: { tempo },
        measures: staff.bars.map((bar, i) => ({
          signature: [bars[i].timeSignatureNumerator, bars[i].timeSignatureDenominator],
          voices: bar.voices.filter((v) => !v.isEmpty).map((v) => ({
            beats: v.beats.map((b) => ({
              duration: beatDuration(b),
              rest: b.isRest,
              graceNote: b.graceType !== 0,
              palmMute: b.notes.some((n) => n.isPalmMute),
              notes: b.notes.map((n) => toNote(n, track, tuning.length, drums)),
            })),
          })),
        })),
      },
    };
  });
  return parts;
}

export function parseScore(bytes) {
  const A = window.alphaTab;
  return A.importer.ScoreLoader.loadScoreFromBytes(bytes, new A.Settings());
}
