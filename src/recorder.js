/*
★ recorder.js

captures 60fps video stream from webgl <canvas> aka captureStream(6)
- merges this with live audio from audioEngine.getRecordingStream()

- uses MediaRecorder API to record chunks for durationMs (5 secs) and stops only vid capture, bundles
- to .webm file, and downloads to browser
*/

// captures canvas + audio to webm and auto-downloads
export function recordCanvasLoop(canvas, audioStream, durationMs = 5000, onProgress) {
  return new Promise((resolve) => {
    const video = canvas.captureStream(60).getVideoTracks();
    const stream = new MediaStream([...video, ...audioStream.getAudioTracks()]);
    // prefer vp9 if supported
    const mimeType = MediaRecorder.isTypeSupported('video/webm; codecs=vp9,opus')
      ? 'video/webm; codecs=vp9,opus'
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
      // stop canvas capture only; the audio stream is reused next time
      video.forEach((track) => track.stop());
      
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

