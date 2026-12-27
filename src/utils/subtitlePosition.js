// The browser draws subtitles itself, along the bottom edge of the video, so
// the player controls would cover them. These helpers move them above the
// controls while the controls are visible.

// Firefox positions each cue through the cue itself. Other browsers move the
// whole subtitle layer in style.css, using the --subtitle-lift variable.
const positionsEachCue = () =>
  Boolean(window.CSS?.supports?.("-moz-appearance", "none"));

const movedCues = new WeakSet();

const isPlacedAtTop = (cue) =>
  cue.line !== "auto" && (cue.snapToLines ? cue.line >= 0 : cue.line < 50);

const cuesAround = (video) =>
  [...(video.textTracks ?? [])]
    .filter((track) => track.mode === "showing")
    .flatMap((track) => [...(track.cues ?? [])])
    .filter(
      (cue) =>
        cue.endTime >= video.currentTime &&
        cue.startTime <= video.currentTime + 2
    );

const moveCue = (cue, line) => {
  if (line === null) {
    if (!movedCues.has(cue)) return;
    cue.snapToLines = true;
    cue.lineAlign = "start";
    cue.line = "auto";
    movedCues.delete(cue);
  } else if (movedCues.has(cue) || cue.line === "auto") {
    if (cue.line === line) return;
    cue.snapToLines = false;
    // Firefox swaps "center" and "end": this puts the cue's bottom edge on the
    // line, however many lines of text it has.
    cue.lineAlign = "center";
    cue.line = line;
    movedCues.add(cue);
  }
};

export const liftSubtitles = (container, video, lift) => {
  if (positionsEachCue()) {
    const height = video.clientHeight;
    const line =
      lift > 0 && height > 0
        ? Math.max(0, Math.floor(100 - (lift / height) * 100))
        : null;
    // Restoring covers every cue, as the viewer may have seeked meanwhile.
    const cues =
      line === null
        ? [...(video.textTracks ?? [])].flatMap((t) => [...(t.cues ?? [])])
        : cuesAround(video);
    cues.forEach((cue) => moveCue(cue, line));
    return;
  }

  // Moving the layer would push subtitles placed at the top out of view.
  const hasTopCue = cuesAround(video).some(
    (cue) => cue.startTime <= video.currentTime && isPlacedAtTop(cue)
  );
  container.style.setProperty(
    "--subtitle-lift",
    `${hasTopCue ? 0 : Math.max(0, lift)}px`
  );
};
