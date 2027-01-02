/*
★ webglRenderer.js

gpu shader & ascii pipeline

class that bridges js state to webgl2 fragment shader (liquid.frag file)
- draws 2 triangles (-1) to (+1)
- preserveDrawingBuffer: true to prevent blank black frames for recorder.js
- 15 ascii characters, .:-~=+*xoa#%&@ 
- render: every animation frame it resized canvas and pushes updated values
    - u_bass
    - u_blobs
    - u_camera
    - u_palette
    - u_lava
    - etc.
  to the shader before calling drawArrays
*/

export class WebGLRenderer {
  constructor(canvas, vertSource, fragSource) {
    this.canvas = canvas;
    // keep buffer intact for recording
    this.gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true });
    if (!this.gl) throw new Error('WebGL2 is not supported in this browser.');

    this.program = this.createProgram(vertSource, fragSource);
    this.gl.useProgram(this.program);

    // fullscreen quad verts
    const quadVerts = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    const buffer = this.gl.createBuffer();
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, quadVerts, this.gl.STATIC_DRAW);

    const posLoc = this.gl.getAttribLocation(this.program, 'a_position');
    this.gl.enableVertexAttribArray(posLoc);
    this.gl.vertexAttribPointer(posLoc, 2, this.gl.FLOAT, false, 0, 0);

    // cache shader uniforms
    this.uniforms = {
      resolution: this.gl.getUniformLocation(this.program, 'u_resolution'),
      time: this.gl.getUniformLocation(this.program, 'u_time'),
      bass: this.gl.getUniformLocation(this.program, 'u_bass'),
      mid: this.gl.getUniformLocation(this.program, 'u_mid'),
      treble: this.gl.getUniformLocation(this.program, 'u_treble'),
      shockwave: this.gl.getUniformLocation(this.program, 'u_shockwave'),
      viscosity: this.gl.getUniformLocation(this.program, 'u_viscosity'),
      blobs: this.gl.getUniformLocation(this.program, 'u_blobs'),
      camera: this.gl.getUniformLocation(this.program, 'u_camera'),
      palette: this.gl.getUniformLocation(this.program, 'u_palette'),
      tint: this.gl.getUniformLocation(this.program, 'u_tint'),
      thermal: this.gl.getUniformLocation(this.program, 'u_thermal'),
      ascii: this.gl.getUniformLocation(this.program, 'u_ascii'),
      lava: this.gl.getUniformLocation(this.program, 'u_lava'),
      is2d: this.gl.getUniformLocation(this.program, 'u_is2d'),
      cell: this.gl.getUniformLocation(this.program, 'u_cell'),
      glyphs: this.gl.getUniformLocation(this.program, 'u_glyphs'),
      glyphCount: this.gl.getUniformLocation(this.program, 'u_glyphCount'),
    };

    this.createGlyphAtlas();
  }

  // draw the ascii characters (light to dense) into one texture strip
  createGlyphAtlas() {
    const glyphs = ' .:-~=+*xoa#%&@';
    const w = 32;
    const h = 52;
    const atlas = document.createElement('canvas');
    atlas.width = w * glyphs.length;
    atlas.height = h;

    const ctx = atlas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, atlas.width, h);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 44px Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    [...glyphs].forEach((c, i) => ctx.fillText(c, i * w + w / 2, h / 2, w));

    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(this.uniforms.glyphs, 0);
    gl.uniform1f(this.uniforms.glyphCount, glyphs.length);
  }

  // compile a single shader
  compileShader(type, source) {
    const shader = this.gl.createShader(type);
    this.gl.shaderSource(shader, source);
    this.gl.compileShader(shader);
    if (!this.gl.getShaderParameter(shader, this.gl.COMPILE_STATUS)) {
      const info = this.gl.getShaderInfoLog(shader);
      this.gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${info}`);
    }
    return shader;
  }

  // link vert + frag shaders
  createProgram(vertSrc, fragSrc) {
    const vert = this.compileShader(this.gl.VERTEX_SHADER, vertSrc);
    const frag = this.compileShader(this.gl.FRAGMENT_SHADER, fragSrc);
    const program = this.gl.createProgram();
    this.gl.attachShader(program, vert);
    this.gl.attachShader(program, frag);
    this.gl.linkProgram(program);
    if (!this.gl.getProgramParameter(program, this.gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${this.gl.getProgramInfoLog(program)}`);
    }
    return program;
  }

  // match canvas size to display
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5); // 3d is heavier to draw
    const width = Math.floor(this.canvas.clientWidth * dpr);
    const height = Math.floor(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.gl.viewport(0, 0, width, height);
    }
  }

  // send uniforms and draw frame
  render(state) {
    this.resize();
    const gl = this.gl;
    gl.uniform2f(this.uniforms.resolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.uniforms.time, state.time);
    gl.uniform1f(this.uniforms.bass, state.bass);
    gl.uniform1f(this.uniforms.mid, state.mid);
    gl.uniform1f(this.uniforms.treble, state.treble);
    gl.uniform1f(this.uniforms.shockwave, state.shockwave);
    gl.uniform1f(this.uniforms.viscosity, state.viscosity);
    gl.uniform4fv(this.uniforms.blobs, state.blobData);
    gl.uniform3fv(this.uniforms.camera, state.camera);

    const dpr = this.canvas.width / this.canvas.clientWidth || 1;
    gl.uniform3fv(this.uniforms.palette, state.palette);
    gl.uniform1f(this.uniforms.tint, state.tint);
    gl.uniform1f(this.uniforms.thermal, state.thermal ? 1 : 0);
    gl.uniform1f(this.uniforms.ascii, state.ascii ? 1 : 0);
    gl.uniform1f(this.uniforms.lava, state.lava ? 1 : 0);
    gl.uniform1f(this.uniforms.is2d, state.is2d ? 1 : 0);
    gl.uniform2f(this.uniforms.cell, 9 * dpr, 14 * dpr);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}
