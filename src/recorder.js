// captures canvas to webm and auto-downloads
export function recordCanvasLoop(canvas, durationMs = 5000, onProgress) {
  return new Promise((resolve) => {
    const stream = canvas.captureStream(60);
    // prefer vp9 if supported
    const mimeType = MediaRecorder.isTypeSupported('video/webm; codecs=vp9')
      ? 'video/webm; codecs=vp9'
      : 'video/webm';

    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 8_000_000,
    });

    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    // save file when done
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fluid-visualizer-${Date.now()}.webm`;
      a.click();
      URL.revokeObjectURL(url);
      resolve();
    };

    recorder.start();
    if (onProgress) onProgress(true);

    // stop after duration
    setTimeout(() => {
      recorder.stop();
      if (onProgress) onProgress(false);
    }, durationMs);
  });
}

