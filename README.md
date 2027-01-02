# fluid audio visualizer
A browser-based fluid audio visualizer that reacts to uploaded songs or live microphone input at 60 FPS.

<img width="1894" height="862" alt="image" src="https://github.com/user-attachments/assets/9c0fc85c-61d4-465d-acdd-05e976dca623" />
<img width="1894" height="862" alt="image" src="https://github.com/user-attachments/assets/ed21c1b0-eef7-4f41-83bb-518509dbe81c" />

# features
- renders 8 dynamic metaballs (blobs) in webgl2 using glsl signed distance fields (sdfs), `smin` blending, and 3d fresnel shading
- processes live microphone input, uploaded audio, via web audio api (`AnalyserNode`) across various frequency bands
- tracks a 43-frame energy buffer to detect drum kicks, bass spikes, and trigger radial screen ripples
- captures webgl frames directly from the canvas via `MediaRecorder` (`60 FPS`) and downloads a `.webm` clip
- saves the latest three uploads in each visitor's browser using IndexedDB.
- double click to reset zoom
- choose Clear to restore the default glass appearance, or Thermal to color blobs by estimated thickness from cool violet to hot yellow-white

## setup
```bash
npm install
npm run dev
```

Recent uploads are stored on the current browser and device. Clearing site data removes them. Browser storage limits and private browsing may affect persistence. No Firebase configuration or paid storage is needed.
